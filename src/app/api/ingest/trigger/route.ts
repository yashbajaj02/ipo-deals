import { NextRequest, NextResponse } from 'next/server';
import { fallbackService } from '@/lib/ingestion/fallback-service';
import { usageTracker } from '@/lib/ingestion/usage-tracker';
import { refreshCompanyResearch } from '@/lib/services/company-research';
import { refreshNextIpoLogo } from '@/lib/ingestion/logo';
import { cleanupExpiredIpoData } from '@/lib/data/retention';
import { refreshIpoLifecycle } from '@/lib/data/lifecycle';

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

  let bodyOptions: { mode?: 'full' | 'static' | 'dynamic' | 'cleanup' | 'gmp' | 'subscription' | 'cmp' | 'listing' | 'lifecycle' | 'research'; resetQuotaBeforeRun?: boolean; useReservedQuota?: boolean; source?: string; slug?: string } = {};
  try {
    const json = await req.json();
    bodyOptions = json || {};
  } catch {
    // Body is optional
  }

  const mode = bodyOptions.mode ?? 'full';

  if (mode === 'lifecycle') return NextResponse.json({ mode, result: await refreshIpoLifecycle() });

  if (mode === 'research') {
    await usageTracker.syncWithDatabase();
    try {
      const result = await refreshCompanyResearch({ slug: bodyOptions.slug });
      const logo = await refreshNextIpoLogo().catch((error) => ({
        status: 'error',
        reason: error instanceof Error ? error.message : 'logo_worker_failed',
      }));
      return NextResponse.json({ mode: 'research', result, logo }, { status: result.error ? 502 : 200 });
    } catch (error) {
      console.warn('[Ingestion] Company research failed:', error);
      return NextResponse.json({ mode: 'research', error: 'Company research failed' }, { status: 500 });
    }
  }

  await usageTracker.syncWithDatabase();
  if (bodyOptions.resetQuotaBeforeRun) {
    fallbackService.resetLockout();
  }

  try {
    const result = await fallbackService.executeIngestionCycle({ ...bodyOptions, mode });

    if (mode === 'full') {
      await cleanupExpiredIpoData();
    }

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
    return NextResponse.json(
      {
        status: 'error',
        error: err instanceof Error ? err.message : String(err),
      },
      { status: 500 }
    );
  }
}
