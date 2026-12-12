import { NextRequest, NextResponse } from 'next/server';
import { fallbackService } from '@/lib/ingestion/fallback-service';
import { usageTracker } from '@/lib/ingestion/usage-tracker';
import { refreshCompanyResearch } from '@/lib/services/company-research';
import { refreshNextIpoLogo } from '@/lib/ingestion/logo';
import { cleanupExpiredIpoData } from '@/lib/data/retention';
import { refreshIpoLifecycle } from '@/lib/data/lifecycle';
import { db, isDatabaseConfigured } from '@/db';
import { ingestionLogs } from '@/db/schema';

/**
 * ==============================================================================
 * CENTRALIZED INGESTION TRIGGER API ROUTE
 * ==============================================================================
 * Route: POST /api/ingest/trigger
 *
 * Rules:
 * 1. Protected by server-side CRON_SECRET authentication header.
 * 2. Never exposes or logs secret values.
 * 3. Runs the configured providers for the requested mode.
 * 4. Persists normalized records into Neon DB so client reads remain 100% cached.
 * ==============================================================================
 */

// Verify incoming authentication
function authenticateRequest(req: NextRequest): boolean {
  const cronSecret = process.env.CRON_SECRET;

  // In production, CRON_SECRET is strictly required
  if (!cronSecret) {
    return process.env.NODE_ENV === 'development';
  }

  const authHeader = req.headers.get('Authorization');
  const customHeader = req.headers.get('x-cron-secret');

  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.substring(7).trim();
    if (token === cronSecret) return true;
  }

  if (customHeader && customHeader.trim() === cronSecret) {
    return true;
  }

  return false;
}

/**
 * GET /api/ingest/trigger
 * Returns current provider status report without triggering external API calls.
 */
export async function GET() {
  await usageTracker.syncWithDatabase();
  const report = fallbackService.getProviderStatusReport();

  return NextResponse.json(
    {
      status: 'ok',
      activeProvider: report.activeProvider,
      providers: report.providers,
      timestamp: new Date().toISOString(),
    },
    { status: 200 }
  );
}

/**
 * POST /api/ingest/trigger
 * Triggers a backend ingestion cycle for the requested mode.
 */
export async function POST(req: NextRequest) {
  if (!authenticateRequest(req)) {
    return NextResponse.json(
      {
        error: 'Unauthorized',
        message: 'Invalid or missing authentication secret. Provide Authorization: Bearer <CRON_SECRET> or x-cron-secret.',
      },
      { status: 401 }
    );
  }

  let bodyOptions: {
    mode?: 'full' | 'static' | 'dynamic' | 'cleanup' | 'gmp' | 'subscription' | 'cmp' | 'listing' | 'lifecycle' | 'research' | 'logo' | 'noop';
    resetQuotaBeforeRun?: boolean;
    useReservedQuota?: boolean;
    source?: string;
    slug?: string;
    retryNotFound?: boolean;
    page?: number;
    scheduledCron?: string;
    scheduledTime?: number;
  } = {};
  try {
    const json = await req.json();
    bodyOptions = json || {};
  } catch {
    // Body is optional
  }

  const mode = bodyOptions.mode ?? 'full';
  const isScheduledWorkerRun = req.headers.get('x-cron-source') === 'cloudflare-worker-scheduled';
  const scheduledCron = req.headers.get('x-cron-trigger') || bodyOptions.scheduledCron || null;
  const scheduledTime = bodyOptions.scheduledTime ?? null;
  const runId = `${Date.now()}-${crypto.randomUUID()}`;
  const recordScheduledRun = async (status: 'CRON_TICK' | 'CRON_STARTED' | 'CRON_COMPLETED' | 'CRON_FAILED', details: Record<string, unknown> = {}) => {
    if (!isScheduledWorkerRun || !isDatabaseConfigured()) return;
    try {
      await db.insert(ingestionLogs).values({
        status,
        recordsProcessed: Number(details.recordsProcessed || 0),
        details: {
          action: 'scheduled_worker_run',
          runId,
          source: 'cloudflare-worker-scheduled',
          cron: scheduledCron,
          scheduledTime,
          mode,
          ...details,
        },
        createdAt: new Date(),
      });
    } catch (error) {
      // Run observability must never block an otherwise healthy ingestion.
      console.warn('[Ingestion] Could not persist scheduled-run audit:', error instanceof Error ? error.message : error);
    }
  };
  if (isScheduledWorkerRun) {
    await recordScheduledRun('CRON_TICK', {
      action: 'scheduled_worker_tick',
      tickedAt: new Date().toISOString(),
    });
  }

  if (mode === 'noop') {
    return new Response(null, { status: 204 });
  }

  await recordScheduledRun('CRON_STARTED', { startedAt: new Date().toISOString() });

  if (mode === 'lifecycle') {
    try {
      const result = await refreshIpoLifecycle();
      await recordScheduledRun('CRON_COMPLETED', { outcome: result.skipped ? 'skipped' : 'success', recordsProcessed: result.updated + result.frozen + result.deleted, result });
      return NextResponse.json({ mode, result });
    } catch (error) {
      await recordScheduledRun('CRON_FAILED', { error: error instanceof Error ? error.message : 'Lifecycle refresh failed' });
      throw error;
    }
  }

  if (mode === 'logo') {
    const result = await refreshNextIpoLogo({
      slug: bodyOptions.slug,
      retryNotFound: bodyOptions.retryNotFound === true,
    }).catch((error) => ({
      status: 'error' as const,
      reason: error instanceof Error ? error.message : 'logo_backfill_failed',
    }));
    return NextResponse.json({ mode: 'logo', result }, { status: result.status === 'error' ? 502 : 200 });
  }

  if (mode === 'research') {
    await usageTracker.syncWithDatabase();
    try {
      const result = await refreshCompanyResearch({ slug: bodyOptions.slug });
      const logo = await refreshNextIpoLogo({ slug: bodyOptions.slug }).catch((error) => ({
        status: 'error',
        reason: error instanceof Error ? error.message : 'logo_worker_failed',
      }));
      const runFailed = Boolean(result.error) || result.failed > 0;
      const responseStatus = runFailed ? 502 : 200;
      await recordScheduledRun(runFailed ? 'CRON_FAILED' : 'CRON_COMPLETED', {
        outcome: runFailed ? 'error' : 'success',
        research: { generated: result.generated, cached: result.cached, insufficient: result.insufficient, failed: result.failed, deferred: result.deferred },
        researchErrors: result.errors.slice(0, 3),
        ...(result.error ? { error: result.error } : {}),
        logoStatus: logo.status,
        logoResult: logo,
      });
      return NextResponse.json({ mode: 'research', result, logo }, { status: responseStatus });
    } catch (error) {
      console.warn('[Ingestion] Company research failed:', error);
      await recordScheduledRun('CRON_FAILED', { error: error instanceof Error ? error.message : 'Company research failed' });
      return NextResponse.json({ mode: 'research', error: 'Company research failed' }, { status: 500 });
    }
  }

  await usageTracker.syncWithDatabase();
  if (bodyOptions.resetQuotaBeforeRun) {
    fallbackService.resetLockout();
  }

  try {
    // The daily GMP slot at 04:30 UTC is also the listing transition at 10:00 IST.
    if (mode === 'gmp' && isScheduledWorkerRun && scheduledTime != null) {
      const slot = new Date(scheduledTime < 1e11 ? scheduledTime * 1000 : scheduledTime);
      if (slot.getUTCHours() === 4 && slot.getUTCMinutes() === 30) await refreshIpoLifecycle();
    }
    const result = await fallbackService.executeIngestionCycle({ ...bodyOptions, mode });

    if (mode === 'full') {
      await cleanupExpiredIpoData();
    }

    await recordScheduledRun(result.success ? 'CRON_COMPLETED' : 'CRON_FAILED', {
      outcome: result.success ? 'success' : 'failed',
      providerUsed: result.providerUsed,
      recordsProcessed: result.recordsProcessed,
      resultDetails: result.details,
    });

    return NextResponse.json(
      {
        status: result.success ? 'success' : 'failed',
        mode,
        result,
        currentReport: fallbackService.getProviderStatusReport(),
      },
      { status: result.success ? 200 : 502 }
    );
  } catch (err) {
    await recordScheduledRun('CRON_FAILED', { error: err instanceof Error ? err.message : String(err) });
    return NextResponse.json(
      {
        status: 'error',
        error: err instanceof Error ? err.message : String(err),
      },
      { status: 500 }
    );
  }
}
