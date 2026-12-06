import { db, isDatabaseConfigured } from '@/db';
import { ingestionLogs, dataSources } from '@/db/schema';
import { gte, desc, eq } from 'drizzle-orm';

/**
 * ==============================================================================
 * SERVER-SIDE API REQUEST USAGE & QUOTA TRACKER (DURABLE NEON STORAGE)
 * ==============================================================================
 * Rules:
 * 1. Counts ONLY real external HTTP requests made to external data providers.
 * 2. Does NOT count database queries, user page loads, or cached responses.
 * 3. Daily Limits & Cadence:
 *    - IPO Guru: 10 requests/day (2 held for authenticated recovery), 1 request / minute
 *    - IPO Alerts: 25 requests/day, 6 requests/minute
 *    - Gemini: 7,000 requests/day, 150 requests/minute
 *    - Upstox: 100 requests / day (disabled unless ENABLE_UPSTOX=true)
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
    dailyLimit: 60,
    dailyReserve: 10,
    minIntervalSeconds: 30,
  },
  ipo_guru: {
    id: 'ipo_guru',
    name: 'IPO Guru',
    dailyLimit: 10,
    dailyReserve: 2,
    requestsPerMinute: 1,
    minIntervalSeconds: 60,
  },
  upstox: {
    id: 'upstox',
    name: 'Upstox Broker API (Opt-In)',
    // Upstox publishes a request-per-second limit rather than a small daily IPO quota.
    // Keep a generous safety ceiling so a provider bug cannot loop indefinitely.
    dailyLimit: 5000,
    requestsPerMinute: 3000,
    minIntervalSeconds: 0,
  },
  gemini: {
    id: 'gemini',
    name: 'Gemini Company Research',
    dailyLimit: 7000,
    requestsPerMinute: 150,
    minIntervalSeconds: 0,
  },
  groq: {
    id: 'groq',
    name: 'Groq Company Research (two-key fallback)',
    dailyLimit: 7000,
    requestsPerMinute: 150,
    minIntervalSeconds: 0,
  },
};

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
  private inMemoryCache: Record<string, StoredProviderUsage> = {
    ipo_guru: { usedToday: 0, lastRequestAt: null },
    ipo_alerts: { usedToday: 0, lastRequestAt: null },
    ipogmp247: { usedToday: 0, lastRequestAt: null },
    upstox: { usedToday: 0, lastRequestAt: null },
    gemini: { usedToday: 0, lastRequestAt: null, recentRequestTimestamps: [] },
    groq: { usedToday: 0, lastRequestAt: null, recentRequestTimestamps: [] },
  };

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

  private getNextISTMidnight(): Date {
    const [year, month, day] = this.getTodayDateStr().split('-').map(Number);
    return new Date(Date.UTC(year, month - 1, day + 1, -5, -30));
  }

  /**
   * Synchronize usage counts and lockout states from Neon ingestion_logs
   */
  public async syncWithDatabase(): Promise<void> {
    const today = this.getTodayDateStr();
    const todayStart = this.getTodayStartIST();

    // Initialize fresh counters for today
    if (this.lastSyncedDate !== today) {
      this.inMemoryCache = {
        ipo_guru: { usedToday: 0, lastRequestAt: null },
        ipo_alerts: { usedToday: 0, lastRequestAt: null },
        upstox: { usedToday: 0, lastRequestAt: null },
        gemini: { usedToday: 0, lastRequestAt: null, recentRequestTimestamps: [] },
        groq: { usedToday: 0, lastRequestAt: null, recentRequestTimestamps: [] },
      };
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

      const counts: Record<string, number> = { ipo_guru: 0, ipo_alerts: 0, upstox: 0, gemini: 0, groq: 0 };
      const lastTimestamps: Record<string, string | null> = { ipo_guru: null, ipo_alerts: null, upstox: null, gemini: null, groq: null };
      const timestampsByProvider: Record<string, number[]> = { ipo_guru: [], ipo_alerts: [], upstox: [], gemini: [], groq: [] };
      const lockouts: Record<string, { isLocked: boolean; lockedUntil: string | null; lockoutReason: string | null }> = {
        ipo_guru: { isLocked: false, lockedUntil: null, lockoutReason: null },
        ipo_alerts: { isLocked: false, lockedUntil: null, lockoutReason: null },
        upstox: { isLocked: false, lockedUntil: null, lockoutReason: null },
        gemini: { isLocked: false, lockedUntil: null, lockoutReason: null },
        groq: { isLocked: false, lockedUntil: null, lockoutReason: null },
      };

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
   * Record that a REAL external request was dispatched to a provider and persist to Neon
   */
  public async recordRequest(
    providerId: string,
    meta?: { status?: string; details?: Record<string, unknown> }
  ): Promise<void> {
    if (!this.inMemoryCache[providerId]) {
      this.inMemoryCache[providerId] = {
        usedToday: 0,
        lastRequestAt: null,
      };
    }

    const providerState = this.inMemoryCache[providerId];
    providerState.usedToday += 1;
    const nowIso = new Date().toISOString();
    providerState.lastRequestAt = nowIso;
    providerState.recentRequestTimestamps = [
      ...(providerState.recentRequestTimestamps || []).filter((timestamp) => timestamp > Date.now() - 60_000),
      Date.now(),
    ];

    const config = PROVIDER_QUOTAS[providerId];
    if (config && providerState.usedToday >= config.dailyLimit) {
      const tomorrow = this.getNextISTMidnight();
      providerState.isLocked = true;
      providerState.lockedUntil = tomorrow.toISOString();
      providerState.lockoutReason = `Daily request quota of ${config.dailyLimit} requests exhausted.`;
    }

    // Persist to Neon DB ingestion_logs if configured
    if (isDatabaseConfigured()) {
      try {
        const dsRow = await db.query.dataSources.findFirst({
          where: eq(dataSources.providerName, providerId),
        });
        await db.insert(ingestionLogs).values({
          dataSourceId: dsRow?.id || null,
          status: meta?.status || 'REQUEST_DISPATCHED',
          recordsProcessed: 0,
          details: {
            providerId,
            action: 'external_api_call',
            usedToday: providerState.usedToday,
            dailyLimit: config?.dailyLimit,
            ...meta?.details,
          },
          createdAt: new Date(),
        });
      } catch (err) {
        console.warn('Could not insert ingestionLog in Neon:', err instanceof Error ? err.message : err);
      }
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
      let isEnabled = true;

      if (id === 'ipo_guru') {
        isConfigured = Boolean(process.env.IPO_GURU_KEY || process.env.IPO_GURU_API_KEY);
      } else if (id === 'ipo_alerts') {
        isConfigured = Boolean(process.env.IPO_ALERTS_KEY || process.env.IPO_ALERTS_API_KEY);
      } else if (id === 'ipogmp247') {
        isConfigured = Boolean(process.env.IPO_GMP_247 || process.env.IPOGMP247_API_KEY);
      } else if (id === 'upstox') {
        isEnabled = process.env.ENABLE_UPSTOX === 'true';
        isConfigured = isEnabled && Boolean(process.env.UPSTOX_API_KEY);
      } else if (id === 'gemini') {
        isConfigured = Boolean(process.env.GEMINI_API_KEY);
      } else if (id === 'groq') {
        isConfigured = Boolean(process.env.GROQ_API_KEY || process.env.GROQ_API_KEY_FALLBACK);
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
