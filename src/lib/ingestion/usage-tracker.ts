import { db, isDatabaseConfigured } from '@/db';
import { ingestionLogs, dataSources, ipoListingResults } from '@/db/schema';
import { gte, desc, eq, sql } from 'drizzle-orm';

/**
 * ==============================================================================
 * SERVER-SIDE API REQUEST USAGE & QUOTA TRACKER (DURABLE NEON STORAGE)
 * ==============================================================================
 * Rules:
 * 1. Counts ONLY real external HTTP requests made to external data providers.
 * 2. Does NOT count database queries, user page loads, or cached responses.
 * 3. Daily Limits & Cadence:
 *    - IPO Guru: 10 requests/day, at least 65 seconds between requests
 *    - IPO Alerts: 25 requests/day, 6 requests/minute
 *    - Gemini and Groq: at most one request per 65 seconds per provider
 * 4. Stored durably in Neon PostgreSQL via `ingestion_logs` table (no local filesystem dependency).
 * 5. Respects `X-RateLimit-Remaining`, `Retry-After`, and `429` status responses.
 * 6. Never exposes API keys.
 * ==============================================================================
 */

export interface ProviderQuotaConfig {
  id: string;
  name: string;
  dailyLimit: number;
  /** Requests held back for authenticated recovery runs. */
  dailyReserve?: number;
  requestsPerMinute?: number;
  minIntervalSeconds: number; // minimum spacing between requests when needed
}

export const PROVIDER_QUOTAS: Record<string, ProviderQuotaConfig> = {
  ipo_alerts: {
    id: 'ipo_alerts',
    name: 'IPO Alerts',
    dailyLimit: 25,
    requestsPerMinute: 6,
    minIntervalSeconds: 0,
  },
  ipogmp247: {
    id: 'ipogmp247',
    name: 'IPOGMP247 Mainboard Basic Feed',
    dailyLimit: 50,
    minIntervalSeconds: 0,
  },
  indian_api: {
    id: 'indian_api',
    name: 'IndianAPI IPO Catalog',
    dailyLimit: 16,
    minIntervalSeconds: 0,
  },
  ipo_guru: {
    id: 'ipo_guru',
    name: 'IPO Guru Rumors',
    dailyLimit: 10,
    // Ten bulk rumor refreshes use this key; catalog uses other providers.
    dailyReserve: 0,
    requestsPerMinute: 1,
    minIntervalSeconds: 65,
  },
  gemini: {
    id: 'gemini',
    name: 'Gemini Company Research',
    dailyLimit: 65,
    requestsPerMinute: 1,
    minIntervalSeconds: 65,
  },
  groq: {
    id: 'groq',
    name: 'Groq Company Research (single-key fallback)',
    dailyLimit: 65,
    requestsPerMinute: 1,
    minIntervalSeconds: 65,
  },
  tavily: {
    id: 'tavily',
    name: 'Tavily Live Company Search',
    dailyLimit: 20,
    requestsPerMinute: 1,
    minIntervalSeconds: 65,
  },
  brandfetch: {
    id: 'brandfetch',
    name: 'Brandfetch Verified Logos',
    dailyLimit: 20,
    requestsPerMinute: 1,
    minIntervalSeconds: 65,
  },
  cloudinary: {
    id: 'cloudinary',
    name: 'Cloudinary Logo Hosting',
    dailyLimit: 20,
    requestsPerMinute: 1,
    minIntervalSeconds: 65,
  },
};

function createEmptyUsageCache(): Record<string, StoredProviderUsage> {
  return Object.fromEntries(Object.keys(PROVIDER_QUOTAS).map((id) => [id, {
    usedToday: 0,
    lastRequestAt: null,
    recentRequestTimestamps: [],
  } satisfies StoredProviderUsage]));
}

export interface StoredProviderUsage {
  usedToday: number;
  lastRequestAt: string | null;
  isLocked?: boolean;
  lockedUntil?: string | null;
  lockoutReason?: string | null;
  recentRequestTimestamps?: number[];
}

export interface ProviderUsageReport {
  id: string;
  name: string;
  dailyLimit: number;
  dailyReserve?: number;
  normalRequestsRemaining?: number;
  requestsPerMinute?: number;
  minIntervalSeconds?: number;
  usedToday: number;
  remainingRequests: number;
  lastRequestAt: string | null;
  isLocked: boolean;
  lockedUntil?: string | null;
  lockoutReason?: string | null;
  isConfigured: boolean;
  isEnabled: boolean;
}

class ApiUsageTracker {
  // Ephemeral in-memory store synchronized with Neon ingestion_logs
  private inMemoryCache: Record<string, StoredProviderUsage> = createEmptyUsageCache();

  private lastSyncedDate: string = '';
  private disabledFeatures: Record<string, string> = {};

  /** Daily provider quotas reset on India Standard Time (IST). */
  public getTodayDateStr(): string {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date());
  }

  private getTodayStartIST(): Date {
    return new Date(`${this.getTodayDateStr()}T00:00:00+05:30`);
  }

  public getNextISTMidnight(): Date {
    const [year, month, day] = this.getTodayDateStr().split('-').map(Number);
    return new Date(Date.UTC(year, month - 1, day + 1, -5, -30));
  }

  public getProviderRetryAt(response?: Response, detail = ''): Date {
    const now = Date.now();
    const midnight = this.getNextISTMidnight().getTime();
    if (response?.status === 402 ||
        ((response?.status === 429 || response?.status === 403) &&
          /per[ _-]?day|daily|requests?[ _-]?\/\s*day/i.test(detail))) {
      return new Date(midnight);
    }
    const retryAfter = response?.headers.get('Retry-After');
    const retryAt = retryAfter && /^\d+(?:\.\d+)?$/.test(retryAfter)
      ? now + Number(retryAfter) * 1_000
      : retryAfter ? Date.parse(retryAfter) : NaN;
    const fallback = response?.status === 429 ? 65_000 : 9 * 60_000;
    return new Date(Math.min(midnight, retryAt > now ? retryAt : now + fallback));
  }

  /**
   * Synchronize usage counts and lockout states from Neon ingestion_logs
   */
  public async syncWithDatabase(): Promise<void> {
    const today = this.getTodayDateStr();
    const todayStart = this.getTodayStartIST();

    // Initialize fresh counters for today
    if (this.lastSyncedDate !== today) {
      this.inMemoryCache = createEmptyUsageCache();
      this.lastSyncedDate = today;
      this.disabledFeatures = {};
    }

    if (!isDatabaseConfigured()) {
      return;
    }

    try {
      // Query today's logs from Neon
      const logs = await db
        .select()
        .from(ingestionLogs)
        .where(gte(ingestionLogs.createdAt, todayStart))
        .orderBy(desc(ingestionLogs.createdAt));

      const providerIds = Object.keys(PROVIDER_QUOTAS);
      const counts = Object.fromEntries(providerIds.map((id) => [id, 0])) as Record<string, number>;
      const lastTimestamps = Object.fromEntries(providerIds.map((id) => [id, null])) as Record<string, string | null>;
      const timestampsByProvider = Object.fromEntries(providerIds.map((id) => [id, []])) as Record<string, number[]>;
      const lockouts = Object.fromEntries(providerIds.map((id) => [id, { isLocked: false, lockedUntil: null, lockoutReason: null }])) as Record<string, { isLocked: boolean; lockedUntil: string | null; lockoutReason: string | null }>;

      for (const log of logs) {
        const details = log.details as Record<string, unknown> | null;
        const pId = String(details?.providerId || '');

        if (pId && counts[pId] !== undefined) {
          // Count each dispatched HTTP request, including failures. Success audit rows are not HTTP calls.
          if (details?.action === 'external_api_call') {
            counts[pId] += 1;
            timestampsByProvider[pId].push(log.createdAt.getTime());
          }

          if (!lastTimestamps[pId] && details?.action === 'external_api_call') {
            lastTimestamps[pId] = log.createdAt.toISOString();
          }

          if (typeof details?.feature === 'string' && typeof details.featureDisabledUntil === 'string' && new Date(details.featureDisabledUntil).getTime() > Date.now()) {
            this.disabledFeatures[`${pId}:${details.feature}`] = details.featureDisabledUntil;
          }

          // Check if log contains active lockout
          if (details?.lockedUntil && typeof details.lockedUntil === 'string') {
            const resetTime = new Date(details.lockedUntil).getTime();
            if (resetTime > Date.now() && !lockouts[pId].isLocked) {
              lockouts[pId] = {
                isLocked: true,
                lockedUntil: details.lockedUntil,
                lockoutReason: typeof details.reason === 'string' ? details.reason : 'Provider rate-limited',
              };
            }
          }
        }
      }

      // Update in-memory state with Neon DB values
      for (const pId of Object.keys(this.inMemoryCache)) {
        this.inMemoryCache[pId] = {
          usedToday: counts[pId] || 0,
          lastRequestAt: lastTimestamps[pId] || null,
          isLocked: lockouts[pId]?.isLocked || false,
          lockedUntil: lockouts[pId]?.lockedUntil || null,
          lockoutReason: lockouts[pId]?.lockoutReason || null,
          recentRequestTimestamps: timestampsByProvider[pId].filter((timestamp) => timestamp > Date.now() - 60_000),
        };

        // Check if daily limit reached
        const config = PROVIDER_QUOTAS[pId];
        if (config && this.inMemoryCache[pId].usedToday >= config.dailyLimit) {
          const tomorrow = this.getNextISTMidnight();
          this.inMemoryCache[pId].isLocked = true;
          this.inMemoryCache[pId].lockedUntil = tomorrow.toISOString();
          this.inMemoryCache[pId].lockoutReason = `Daily request quota of ${config.dailyLimit} requests reached.`;
        }
      }
    } catch (err) {
      console.warn('Neon sync warning (using in-memory tracking):', err instanceof Error ? err.message : err);
    }
  }

  /**
   * Get remaining requests for a provider today
   */
  public getRemainingRequests(providerId: string): number {
    const config = PROVIDER_QUOTAS[providerId];
    if (!config) return 0;

    const used = this.inMemoryCache[providerId]?.usedToday || 0;
    return Math.max(0, config.dailyLimit - used);
  }

  /** Remaining daily requests excluding any recovery reserve. */
  public getNormalRequestsRemaining(providerId: string): number {
    const config = PROVIDER_QUOTAS[providerId];
    if (!config) return 0;
    const used = this.inMemoryCache[providerId]?.usedToday || 0;
    return Math.max(0, config.dailyLimit - (config.dailyReserve || 0) - used);
  }

  /** Milliseconds until the provider's minimum request spacing has elapsed. */
  public getRequestPacingDelayMs(providerId: string): number {
    const config = PROVIDER_QUOTAS[providerId];
    const lastRequestAt = this.inMemoryCache[providerId]?.lastRequestAt;
    if (!config?.minIntervalSeconds || !lastRequestAt) return 0;
    return Math.max(0, config.minIntervalSeconds * 1000 - (Date.now() - new Date(lastRequestAt).getTime()));
  }

  public isFeatureDisabled(providerId: string, feature: string): boolean {
    const key = `${providerId}:${feature}`;
    const disabledUntil = this.disabledFeatures[key];
    if (!disabledUntil) return false;
    if (new Date(disabledUntil).getTime() > Date.now()) return true;
    delete this.disabledFeatures[key];
    return false;
  }

  public async disableFeatureUntilNextQuotaDay(providerId: string, feature: string, reason: string): Promise<void> {
    const disabledUntil = this.getNextISTMidnight().toISOString();
    this.disabledFeatures[`${providerId}:${feature}`] = disabledUntil;
    if (!isDatabaseConfigured()) return;
    try {
      const dsRow = await db.query.dataSources.findFirst({ where: eq(dataSources.providerName, providerId) });
      await db.insert(ingestionLogs).values({
        dataSourceId: dsRow?.id || null,
        status: 'FEATURE_UNAVAILABLE',
        recordsProcessed: 0,
        details: { providerId, feature, featureDisabledUntil: disabledUntil, reason },
        createdAt: new Date(),
      });
    } catch (err) {
      console.warn('Could not persist unavailable provider feature:', err instanceof Error ? err.message : err);
    }
  }

  /**
   * Check if a provider has available daily quota and is not rate-locked
   */
  public hasQuota(providerId: string, allowReserved = false): boolean {
    const config = PROVIDER_QUOTAS[providerId];
    if (!config) return false;
    // The durable reservation applies the new IST day even before a refresh.
    if (this.lastSyncedDate !== this.getTodayDateStr()) return true;
    const info = this.inMemoryCache[providerId];
    const effectiveLimit = config.dailyLimit - (!allowReserved ? (config.dailyReserve || 0) : 0);
    if ((info?.usedToday || 0) >= effectiveLimit) return false;
    if (info?.isLocked && info.lockedUntil) {
      const resetTime = new Date(info.lockedUntil).getTime();
      if (Date.now() < resetTime) {
        return false;
      } else {
        // Lockout expired
        info.isLocked = false;
        info.lockedUntil = null;
        info.lockoutReason = null;
      }
    }

    // Check per-provider pacing and rolling-minute limits.
    if (config.requestsPerMinute && (info?.recentRequestTimestamps || []).filter((timestamp) => timestamp > Date.now() - 60_000).length >= config.requestsPerMinute) {
      return false;
    }

    if (config.minIntervalSeconds && config.minIntervalSeconds > 0 && info?.lastRequestAt) {
      const elapsedSeconds = (Date.now() - new Date(info.lastRequestAt).getTime()) / 1000;
      if (elapsedSeconds < config.minIntervalSeconds) {
        return false;
      }
    }

    return true;
  }

  /**
   * Atomically reserve one outbound request in Neon. The advisory lock makes
   * the daily circuit breaker safe when several scheduler invocations run at
   * the same time (the old in-memory check allowed the 46-call Guru burst).
   */
  public async reserveRequest(
    providerId: string,
    meta?: { details?: Record<string, unknown>; listingIpoId?: string },
    allowReserved = false
  ): Promise<boolean> {
    const config = PROVIDER_QUOTAS[providerId];
    if (!config) return false;

    // Quota enforcement must survive Worker isolate changes. If Neon is not
    // reachable/configured, fail closed instead of making an unmetered call.
    if (!isDatabaseConfigured()) return false;

    const todayStart = this.getTodayStartIST();
    const now = new Date();
    const details = {
      providerId,
      action: 'external_api_call',
      endpoint: meta?.details?.endpoint,
      reservation: 'atomic',
      dailyLimit: config.dailyLimit,
      ...meta?.details,
      ...(meta?.listingIpoId ? { listingIpoId: meta.listingIpoId } : {}),
    };

    try {
      const [, result] = await db.batch([
        db.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${providerId}))`),
        db.execute(sql`
        WITH usage AS (
          SELECT
            COUNT(*)::int AS used,
            MAX(l.created_at) AS last_request_at,
            COUNT(*) FILTER (WHERE l.created_at >= ${new Date(now.getTime() - 60_000)})::int AS recent_minute
          FROM ${ingestionLogs} l
          WHERE l.created_at >= ${todayStart}
            AND l.details->>'providerId' = ${providerId}
            AND l.details->>'action' = 'external_api_call'
        ), active_lockout AS (
          SELECT MAX(NULLIF(l.details->>'lockedUntil', '')::timestamptz) AS locked_until
          FROM ${ingestionLogs} l
          WHERE l.details->>'providerId' = ${providerId}
            AND l.status = 'RATE_LIMITED'
            AND NULLIF(l.details->>'lockedUntil', '')::timestamptz > ${now}
        ), inserted AS (
          INSERT INTO ${ingestionLogs} (data_source_id, status, records_processed, details, created_at)
          SELECT (
            SELECT ds.id FROM ${dataSources} ds
            WHERE ds.provider_name = ${providerId}
            ORDER BY ds.created_at ASC
            LIMIT 1
          ), 'REQUEST_DISPATCHED', 0, ${JSON.stringify(details)}::jsonb, ${now}
          FROM usage CROSS JOIN active_lockout
          WHERE usage.used < ${config.dailyLimit - (allowReserved ? 0 : (config.dailyReserve || 0))}
            AND (usage.last_request_at IS NULL OR usage.last_request_at <= ${new Date(now.getTime() - config.minIntervalSeconds * 1000)})
            AND usage.recent_minute < ${config.requestsPerMinute ?? 2147483647}
            AND active_lockout.locked_until IS NULL
            ${meta?.listingIpoId ? sql`
              AND NOT EXISTS (
                SELECT 1 FROM ${ingestionLogs} l
                WHERE l.created_at >= ${todayStart}
                  AND l.status = 'REQUEST_DISPATCHED'
                  AND l.details->>'providerId' = ${providerId}
                  AND l.details->>'listingIpoId' = ${meta.listingIpoId}
              )
              AND NOT EXISTS (
                SELECT 1 FROM ${ipoListingResults}
                WHERE ${ipoListingResults.ipoId} = ${meta.listingIpoId}
                  AND ${ipoListingResults.listingPrice} > 0
              )` : sql``}
          RETURNING id
        )
        SELECT usage.used AS used_before, usage.last_request_at, usage.recent_minute,
          active_lockout.locked_until,
          (SELECT COUNT(*)::int FROM inserted) AS reserved
        FROM usage CROSS JOIN active_lockout
        `),
      ]);
      const row = (result.rows?.[0] ?? {}) as {
        used_before?: number | string;
        last_request_at?: Date | string | null;
        recent_minute?: number | string;
        locked_until?: Date | string | null;
        reserved?: number | string;
      };
      const usedBefore = Number(row.used_before || 0);
      const reserved = Number(row.reserved || 0);
      if (reserved !== 1) {
        const state = this.inMemoryCache[providerId] || { usedToday: usedBefore, lastRequestAt: null };
        state.usedToday = Math.max(state.usedToday || 0, usedBefore);
        state.lastRequestAt = row.last_request_at ? new Date(row.last_request_at).toISOString() : state.lastRequestAt;
        if (row.locked_until) {
          state.isLocked = true;
          state.lockedUntil = new Date(row.locked_until).toISOString();
          state.lockoutReason = 'Provider is locked after a previous provider error.';
        } else if (usedBefore >= config.dailyLimit - (allowReserved ? 0 : (config.dailyReserve || 0))) {
          state.isLocked = true;
          state.lockedUntil = this.getNextISTMidnight().toISOString();
          state.lockoutReason = `Daily request quota of ${config.dailyLimit} requests exhausted.`;
        } else if (state.lastRequestAt && Date.now() - new Date(state.lastRequestAt).getTime() < config.minIntervalSeconds * 1000) {
          state.isLocked = false;
          state.lockedUntil = new Date(new Date(state.lastRequestAt).getTime() + config.minIntervalSeconds * 1000).toISOString();
          state.lockoutReason = `Minimum spacing is ${config.minIntervalSeconds} seconds.`;
        } else {
          state.isLocked = false;
          state.lockedUntil = new Date(Date.now() + 60_000).toISOString();
          state.lockoutReason = `Rolling limit is ${config.requestsPerMinute} request(s) per minute.`;
        }
        this.inMemoryCache[providerId] = state;
        return false;
      }

      const state = this.inMemoryCache[providerId] || { usedToday: 0, lastRequestAt: null };
      state.usedToday = usedBefore + 1;
      state.lastRequestAt = now.toISOString();
      state.recentRequestTimestamps = [
        ...(state.recentRequestTimestamps || []).filter((timestamp) => timestamp > Date.now() - 60_000),
        now.getTime(),
      ];
      this.inMemoryCache[providerId] = state;
      return true;
    } catch (err) {
      console.warn('Atomic provider reservation failed:', err instanceof Error ? err.message : err);
      return false;
    }
  }

  /**
   * Set rate-limit / lockout state for a provider (e.g. from 429 response or header)
   */
  public async lockProvider(providerId: string, resetAt: Date, reason: string): Promise<void> {
    if (!this.inMemoryCache[providerId]) {
      this.inMemoryCache[providerId] = {
        usedToday: 0,
        lastRequestAt: null,
      };
    }

    const providerState = this.inMemoryCache[providerId];
    providerState.isLocked = true;
    providerState.lockedUntil = resetAt.toISOString();
    providerState.lockoutReason = reason;

    // Persist lockout audit in Neon DB
    if (isDatabaseConfigured()) {
      try {
        const dsRow = await db.query.dataSources.findFirst({
          where: eq(dataSources.providerName, providerId),
        });
        await db.insert(ingestionLogs).values({
          dataSourceId: dsRow?.id || null,
          status: 'RATE_LIMITED',
          recordsProcessed: 0,
          details: {
            providerId,
            lockedUntil: resetAt.toISOString(),
            reason,
          },
          createdAt: new Date(),
        });
      } catch (err) {
        console.warn('Could not insert lockout log in Neon:', err instanceof Error ? err.message : err);
      }
    }
  }

  /**
   * Manually unlock or reset provider lockout
   */
  public resetLockout(providerId?: string): void {
    if (providerId) {
      if (this.inMemoryCache[providerId]) {
        this.inMemoryCache[providerId].isLocked = false;
        this.inMemoryCache[providerId].lockedUntil = null;
        this.inMemoryCache[providerId].lockoutReason = null;
        // Clearing a provider lock must not reset daily request accounting.
      }
    } else {
      Object.keys(this.inMemoryCache).forEach((id) => {
        this.inMemoryCache[id].isLocked = false;
        this.inMemoryCache[id].lockedUntil = null;
        this.inMemoryCache[id].lockoutReason = null;
        // Clearing provider locks must not reset daily request accounting.
      });
    }
  }

  /**
   * Generate full usage report across all providers
   */
  public getUsageReport(activeProviderId: string): {
    date: string;
    activeProvider: string;
    providers: Record<string, ProviderUsageReport>;
  } {
    const today = this.getTodayDateStr();
    const result: Record<string, ProviderUsageReport> = {};

    Object.entries(PROVIDER_QUOTAS).forEach(([id, config]) => {
      const state = this.inMemoryCache[id] || {
        usedToday: 0,
        lastRequestAt: null,
      };

      const reserve = config.dailyReserve || 0;
      const normalRequestsRemaining = Math.max(0, config.dailyLimit - reserve - state.usedToday);
      const isLocked = Boolean((state.isLocked && state.lockedUntil && new Date(state.lockedUntil).getTime() > Date.now()) || normalRequestsRemaining === 0);

      let isConfigured = false;
      const isEnabled = true;

      if (id === 'ipo_guru') {
        isConfigured = Boolean(process.env.IPO_GURU_KEY || process.env.IPO_GURU_API_KEY);
      } else if (id === 'ipo_alerts') {
        isConfigured = Boolean(process.env.IPO_ALERTS_KEY || process.env.IPO_ALERTS_API_KEY);
      } else if (id === 'ipogmp247') {
        isConfigured = Boolean(process.env.IPO_GMP_247 || process.env.IPOGMP247_API_KEY);
      } else if (id === 'indian_api') {
        isConfigured = Boolean(process.env.INDIAN_API_KEY);
      } else if (id === 'gemini') {
        isConfigured = Boolean(process.env.GEMINI_API_KEY);
      } else if (id === 'groq') {
        isConfigured = Boolean(process.env.GROQ_API_KEY);
      } else if (id === 'brandfetch') {
        isConfigured = Boolean(process.env.BRANDFETCH_API_KEY);
      } else if (id === 'cloudinary') {
        isConfigured = Boolean(process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET);
      }

      result[id] = {
        id,
        name: config.name,
        dailyLimit: config.dailyLimit,
        dailyReserve: config.dailyReserve || 0,
        normalRequestsRemaining,
        requestsPerMinute: config.requestsPerMinute,
        minIntervalSeconds: config.minIntervalSeconds,
        usedToday: state.usedToday,
        remainingRequests: Math.max(0, config.dailyLimit - state.usedToday),
        lastRequestAt: state.lastRequestAt,
        isLocked,
        lockedUntil: isLocked ? state.lockedUntil : null,
        lockoutReason: isLocked ? (state.lockoutReason || (normalRequestsRemaining === 0 && config.dailyReserve ? `${config.dailyReserve} requests held for recovery.` : 'Daily request cap reached.')) : null,
        isConfigured,
        isEnabled,
      };
    });

    return {
      date: today,
      activeProvider: activeProviderId,
      providers: result,
    };
  }
}

export const usageTracker = new ApiUsageTracker();
