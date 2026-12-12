import {
  ExternalIpoProviderAdapter,
  ProviderQuotaExceededError,
  IngestionCycleResult,
} from './types';
import { IpoAlertsProviderAdapter } from './adapters/ipo-alerts';
import { IpoGuruProviderAdapter } from './adapters/ipo-guru';
import { IpoGmp247ProviderAdapter } from './adapters/ipogmp247';
import { IndianApiProviderAdapter } from './adapters/indian-api';
import { saveIngestionDataToNeon, recordIngestionFailureLog } from './storage';
import { usageTracker, ProviderUsageReport } from './usage-tracker';
import { recalculateAllIpoActionScores } from '@/lib/services/ipo-action-engine';
import { db, isDatabaseConfigured } from '@/db';
import { ipos, ipoDates, ipoListingResults, ingestionLogs } from '@/db/schema';
import { and, desc, eq, gte, inArray, lt, lte, or, sql } from 'drizzle-orm';
import { cleanupExpiredIpoData } from '@/lib/data/retention';
import { getDaysPriorIST, getISTDateString } from '@/lib/data/ipos';
import { isListingCaptureWindow } from '@/lib/ipo-prices';
import { saveMarketQuoteSnapshot } from '@/lib/data/market-quote-snapshot';
import { getISTTimeString, isSubscriptionOfferOpen } from './offer-window';
import { getNextIpoAlertsPage } from './page-rotation';

const MAX_SUBSCRIPTION_PAGES_PER_RUN = 2;

export interface QuotaLockoutInfo {
  providerId: string;
  resetAt: Date;
  reason: string;
  statusCode?: number;
}

export interface IngestionOptions {
  mode?: 'full' | 'static' | 'dynamic' | 'cleanup' | 'gmp' | 'subscription' | 'cmp' | 'listing';
  resetQuotaBeforeRun?: boolean;
  useReservedQuota?: boolean;
  page?: number;
}

/**
 * ==============================================================================
 * CENTRALIZED MULTI-PROVIDER ACTIVE INGESTION SERVICE
 * ==============================================================================
 * Architectural Invariants:
 * 1. IPO Alerts, IPO Guru, and IPOGMP247 are active data providers.
 * 2. NO global Primary/Fallback hierarchy exists; neither provider blocks the other.
 * 3. In every ingestion cycle, all configured and un-locked IPO providers are executed.
 * 4. Field-level responsibilities:
 *    - IndianAPI: daily catalog plus listed share prices by company name.
 *    - IPO Alerts: open IPO static-field backfill and paged live subscriptions.
 *    - IPO Guru: live Rumors (GMP) only.
 *    - IPOGMP247: basic catalog fallback only after both catalog sources fail.
 * 5. Non-destructive merge preserves valid Neon fields; quote tables hold only latest snapshots.
 * 6. Individual provider failure affects only that provider's fields; the other provider's
 *    data is still processed and persisted cleanly.
 * ==============================================================================
 */
export class FallbackProviderService {
  private readonly ipoAlerts: IpoAlertsProviderAdapter;
  private readonly ipoGuru: IpoGuruProviderAdapter;
  private readonly ipogmp247: IpoGmp247ProviderAdapter;
  private readonly indianApi: IndianApiProviderAdapter;

  constructor() {
    this.ipoAlerts = new IpoAlertsProviderAdapter();
    this.ipoGuru = new IpoGuruProviderAdapter();
    this.ipogmp247 = new IpoGmp247ProviderAdapter();
    this.indianApi = new IndianApiProviderAdapter();
  }

  /**
   * Check whether a provider is currently locked out or out of quota.
   */
  public isProviderLocked(providerId: string): boolean {
    return !usageTracker.hasQuota(providerId);
  }

  /**
   * Lock a provider for its rate limit / quota window.
   */
  public async lockProvider(providerId: string, resetAt: Date, reason: string): Promise<void> {
    await usageTracker.lockProvider(providerId, resetAt, reason);
  }

  /**
   * Reset quota lockout manually.
   */
  public resetLockout(providerId?: string): void {
    usageTracker.resetLockout(providerId);
  }

  /**
   * Retrieve current status of all providers, usage counters, and active quota lockouts.
   */
  public getProviderStatusReport(): {
    activeProvider: string;
    date: string;
    providers: Record<string, ProviderUsageReport>;
  } {
    return usageTracker.getUsageReport('ipo_alerts, ipo_guru, ipogmp247, indian_api');
  }

  /**
   * Returns active external provider adapters.
   */
  public determineActiveProvider(): ExternalIpoProviderAdapter {
    return this.ipoAlerts;
  }

  /**
   * Execute a backend ingestion cycle with mode-based static/dynamic field separation.
   */
  public async executeIngestionCycle(options?: IngestionOptions): Promise<IngestionCycleResult> {
    const mode = options?.mode || 'full';

    if (options?.resetQuotaBeforeRun) {
      this.resetLockout();
    }

    if (mode === 'cleanup') {
      const cleanupResult = await cleanupExpiredIpoData();
      return {
        success: true,
        providerUsed: 'none',
        fallbackOccurred: false,
        recordsProcessed: cleanupResult.deletedCount,
        timestamp: new Date(),
        details: { mode: 'cleanup', deletedCount: cleanupResult.deletedCount },
      };
    }

    if (mode === 'cmp' || mode === 'listing') {
      return this.refreshListedPrices(mode);
    }

    const fetchedAt = new Date();
    const succeededProviders: string[] = [];
    const failedProviders: string[] = [];
    const detailsMap: Record<string, unknown> = { mode };
    let totalRecordsProcessed = 0;

    // Rumor refreshes are deliberately narrow: request only quote data, then
    // persist it against existing IPO rows. Never spend catalog/subscription
    // credits during a quote-only scheduler run.
    if (mode === 'gmp') {
      const providers = [this.ipoGuru];
      for (const provider of providers) {
        if (!provider.isConfigured() || !usageTracker.hasQuota(provider.providerId, options?.useReservedQuota === true)) {
          detailsMap[provider.providerId] = { status: 'skipped', reason: 'Not configured or quota circuit is active' };
          continue;
        }
        try {
          const gmpData = await provider.fetchGmpData();
          if (gmpData.length === 0) {
            detailsMap[provider.providerId] = { status: 'empty', gmpCount: 0 };
            continue;
          }
          const saved = await saveIngestionDataToNeon({
            providerId: provider.providerId,
            providerName: provider.providerName,
            ipos: [],
            gmpData,
            subscriptionData: [],
            fetchedAt,
          });
          if (!saved.savedToDatabase) throw new Error(saved.error || 'Could not save quote data to Neon');
          succeededProviders.push(provider.providerId);
          totalRecordsProcessed += saved.gmpProcessed;
          detailsMap[provider.providerId] = { status: 'success', gmpCount: saved.gmpProcessed };
          break;
        } catch (error) {
          failedProviders.push(provider.providerId);
          detailsMap[provider.providerId] = { status: 'error', error: error instanceof Error ? error.message : String(error) };
        }
      }
      if (succeededProviders.length) {
        recalculateAllIpoActionScores().catch((err) => console.warn('[ActionEngine] Post-rumor refresh recalculation error:', err));
      }
      return {
        success: succeededProviders.length > 0,
        providerUsed: succeededProviders.join(', ') || 'none',
        fallbackOccurred: succeededProviders.length > 1,
        recordsProcessed: totalRecordsProcessed,
        timestamp: fetchedAt,
        details: { ...detailsMap, succeededProviders, failedProviders },
      };
    }

    // --------------------------------------------------------------------------
    // DYNAMIC MODE PRE-CHECK: Check if there are active OPEN IPOs
    // --------------------------------------------------------------------------
    if (mode === 'dynamic' && isDatabaseConfigured()) {
      let hasActiveOpenIpos = true;
      try {
        const openList = await db
          .select({ id: ipos.id })
          .from(ipos)
          .where(eq(ipos.status, 'OPEN'));
        hasActiveOpenIpos = openList.length > 0;
      } catch (err) {
        console.warn('[Ingestion] Open IPO count query warning:', err);
        hasActiveOpenIpos = true;
      }

      if (!hasActiveOpenIpos) {
        return {
          success: true,
          providerUsed: 'none',
          fallbackOccurred: false,
          recordsProcessed: 0,
          timestamp: fetchedAt,
          details: {
            mode: 'dynamic',
            skipped: true,
            reason: 'No active OPEN IPOs found in database. Dynamic API fetch skipped to preserve quota.',
          },
        };
      }
    }

    // Daily catalog pass: query IndianAPI first, then always ask IPO Alerts to
    // backfill its missing official fields. IPOGMP247 is used only when both
    // primary feeds fail; provider success is independent of whether a feed is
    // temporarily empty.
    if (mode === 'static' || mode === 'full') {
      let indianSucceeded = false;
      let alertsSucceeded = false;

      if (this.indianApi.isConfigured()) {
        try {
          const iposList = await this.indianApi.fetchIpos();
          const saved = await saveIngestionDataToNeon({ providerId: this.indianApi.providerId, providerName: this.indianApi.providerName, ipos: iposList, gmpData: [], subscriptionData: [], fetchedAt });
          if (!saved.savedToDatabase) throw new Error(saved.error || 'IndianAPI data could not be saved to Neon');
          indianSucceeded = true;
          succeededProviders.push(this.indianApi.providerId);
          totalRecordsProcessed += saved.iposProcessed;
          detailsMap.indianApi = { status: 'success', recordsProcessed: saved.iposProcessed };
        } catch (error) {
          failedProviders.push(this.indianApi.providerId);
          detailsMap.indianApi = { status: 'error', error: error instanceof Error ? error.message : String(error) };
          await recordIngestionFailureLog({ providerId: this.indianApi.providerId, providerName: this.indianApi.providerName, error: error instanceof Error ? error.message : String(error), statusCode: error instanceof ProviderQuotaExceededError ? error.statusCode : 500, rateLimited: error instanceof ProviderQuotaExceededError, attemptedAt: fetchedAt });
        }
      } else {
        failedProviders.push(this.indianApi.providerId);
        detailsMap.indianApi = { status: 'skipped', reason: 'API key not configured' };
      }

      if (this.ipoAlerts.isConfigured()) {
        try {
          const iposList = await this.ipoAlerts.fetchIpos();
          const saved = await saveIngestionDataToNeon({ providerId: this.ipoAlerts.providerId, providerName: this.ipoAlerts.providerName, ipos: iposList, gmpData: [], subscriptionData: [], fetchedAt });
          if (!saved.savedToDatabase) throw new Error(saved.error || 'IPO Alerts data could not be saved to Neon');
          alertsSucceeded = true;
          succeededProviders.push(this.ipoAlerts.providerId);
          totalRecordsProcessed += saved.iposProcessed;
          detailsMap.ipoAlerts = { status: 'success', recordsProcessed: saved.iposProcessed, scope: 'missing-field-backfill' };
        } catch (error) {
          failedProviders.push(this.ipoAlerts.providerId);
          detailsMap.ipoAlerts = { status: 'error', error: error instanceof Error ? error.message : String(error) };
          await recordIngestionFailureLog({ providerId: this.ipoAlerts.providerId, providerName: this.ipoAlerts.providerName, error: error instanceof Error ? error.message : String(error), statusCode: error instanceof ProviderQuotaExceededError ? error.statusCode : 500, rateLimited: error instanceof ProviderQuotaExceededError, attemptedAt: fetchedAt });
        }
      } else {
        failedProviders.push(this.ipoAlerts.providerId);
        detailsMap.ipoAlerts = { status: 'skipped', reason: 'API key not configured' };
      }

      if (!indianSucceeded && !alertsSucceeded && this.ipogmp247.isConfigured()) {
        try {
          const iposList = await this.ipogmp247.fetchIpos();
          const saved = await saveIngestionDataToNeon({ providerId: this.ipogmp247.providerId, providerName: this.ipogmp247.providerName, ipos: iposList, gmpData: [], subscriptionData: [], fetchedAt });
          if (!saved.savedToDatabase) throw new Error(saved.error || 'IPOGMP247 data could not be saved to Neon');
          succeededProviders.push(this.ipogmp247.providerId);
          totalRecordsProcessed += saved.iposProcessed;
          detailsMap.ipogmp247 = { status: 'success', recordsProcessed: saved.iposProcessed, scope: 'fallback-basic-catalog' };
        } catch (error) {
          failedProviders.push(this.ipogmp247.providerId);
          detailsMap.ipogmp247 = { status: 'error', error: error instanceof Error ? error.message : String(error) };
          await recordIngestionFailureLog({ providerId: this.ipogmp247.providerId, providerName: this.ipogmp247.providerName, error: error instanceof Error ? error.message : String(error), statusCode: error instanceof ProviderQuotaExceededError ? error.statusCode : 500, rateLimited: error instanceof ProviderQuotaExceededError, attemptedAt: fetchedAt });
        }
      } else {
        detailsMap.ipogmp247 = { status: 'skipped', reason: 'Primary catalog/backfill feeds succeeded or backup is not configured' };
      }
    }

    const shouldRunAlerts = mode === 'subscription';
    if (shouldRunAlerts && this.ipoAlerts.isConfigured() && usageTracker.hasQuota(this.ipoAlerts.providerId, options?.useReservedQuota === true)) {
      try {
        const asOfDate = getISTDateString(fetchedAt);
        // The read layer treats the offer window as authoritative. Include
        // CLOSED provider rows when their close date is today: the UI still
        // correctly displays them as OPEN through the inclusive close date.
        const offerCandidates = await db.select({
          id: ipos.id,
          status: ipos.status,
          offerStartDate: ipoDates.offerStartDate,
          offerEndDate: ipoDates.offerEndDate,
        }).from(ipos)
          .leftJoin(ipoDates, eq(ipoDates.ipoId, ipos.id))
          .where(and(eq(ipos.isArchived, false), or(eq(ipos.status, 'OPEN'), eq(ipos.status, 'CLOSED'))));
        const openRows = offerCandidates.filter((row) =>
          isSubscriptionOfferOpen(row.status, row.offerStartDate, row.offerEndDate, asOfDate, getISTTimeString(fetchedAt))
        );
        // Page through the provider's catalog size, not the local IPO count:
        // a missing local row (such as Atomberg) must still be discoverable on
        // a later page. Persist each page and totalPages in the scheduled-run
        // log so the next invocation resumes after the last provider page.
        const [lastPageRun] = await db.select({ details: ingestionLogs.details })
          .from(ingestionLogs)
          .where(and(
            inArray(ingestionLogs.status, ['CRON_COMPLETED', 'CRON_FAILED']),
            sql`${ingestionLogs.details}->>'action' = 'scheduled_worker_run'`,
            sql`${ingestionLogs.details}->>'mode' = 'subscription'`,
            sql`${ingestionLogs.details}->'resultDetails'->'ipoAlerts'->>'page' IS NOT NULL`,
          ))
          .orderBy(desc(ingestionLogs.createdAt))
          .limit(1);
        const lastDetails = (lastPageRun?.details ?? {}) as Record<string, unknown>;
        const lastIpoAlerts = ((lastDetails.resultDetails as Record<string, unknown> | undefined)?.ipoAlerts ?? {}) as Record<string, unknown>;
        const lastPage = Number(lastIpoAlerts.page);
        const lastTotalPages = Number(lastIpoAlerts.totalPages);
        const page = getNextIpoAlertsPage(
          Number.isInteger(lastPage) && lastPage > 0 ? lastPage : null,
          lastTotalPages,
          Number.isInteger(options?.page) ? Number(options?.page) : undefined,
        );
        if (!openRows.length) {
          detailsMap.ipoAlerts = { status: 'skipped', reason: 'No open IPOs in Neon', page };
        } else {
          // The free tier yields one IPO per page. Cover two pages per slot
          // within the provider's 25/day cap, and persist page one before moving
          // on so a later failure cannot discard an earlier successful save.
          const pageResults: Array<Record<string, unknown>> = [];
          const visitedPages = new Set<number>();
          let currentPage = page;
          let totalPages = lastTotalPages;
          let pageFailure: string | undefined;

          for (let index = 0; index < MAX_SUBSCRIPTION_PAGES_PER_RUN; index++) {
            visitedPages.add(currentPage);
            try {
              const [iposList, subscriptionData] = await Promise.all([
                this.ipoAlerts.fetchIpos(currentPage),
                this.ipoAlerts.fetchSubscriptionPage(currentPage),
              ]);
              totalPages = this.ipoAlerts.getTotalPages(currentPage);
              const providerPage = this.ipoAlerts.getSubscriptionPageAudit();
              const saveResult = await saveIngestionDataToNeon({
                providerId: this.ipoAlerts.providerId,
                providerName: this.ipoAlerts.providerName,
                ipos: iposList,
                gmpData: [],
                subscriptionData,
                fetchedAt,
              });

              if (!saveResult.savedToDatabase) throw new Error(saveResult.error || 'Subscription data could not be saved to Neon');
              totalRecordsProcessed += saveResult.iposProcessed + saveResult.subscriptionsProcessed;
              pageResults.push({
                page: currentPage,
                providerReturnedRows: providerPage?.returnedRows ?? 0,
                normalizedRows: providerPage?.normalizedRows ?? 0,
                providerRows: providerPage?.rows ?? [],
                catalogRowsSaved: saveResult.iposProcessed,
                subscriptionsSaved: saveResult.subscriptionsProcessed,
                saveOutcomes: saveResult.subscriptionOutcomes ?? [],
              });

              if (!totalPages || currentPage >= totalPages || index + 1 >= MAX_SUBSCRIPTION_PAGES_PER_RUN) break;
              const nextPage = getNextIpoAlertsPage(currentPage, totalPages);
              if (visitedPages.has(nextPage)) break;
              currentPage = nextPage;
            } catch (error) {
              pageFailure = error instanceof Error ? error.message : String(error);
              if (!pageResults.length) throw error;
              await recordIngestionFailureLog({
                providerId: this.ipoAlerts.providerId,
                providerName: this.ipoAlerts.providerName,
                error: `Subscription page ${currentPage} failed after ${pageResults.length} page(s) saved: ${pageFailure}`,
                statusCode: error instanceof ProviderQuotaExceededError ? error.statusCode : 500,
                rateLimited: error instanceof ProviderQuotaExceededError,
                attemptedAt: fetchedAt,
              });
              failedProviders.push(this.ipoAlerts.providerId);
              break;
            }
          }

          if (pageResults.length) succeededProviders.push(this.ipoAlerts.providerId);
          detailsMap.ipoAlerts = {
            status: pageFailure ? 'partial' : pageResults.some((result) => Number(result.providerReturnedRows) > 0) ? 'success' : 'empty_page',
            page: pageResults.at(-1)?.page ?? page,
            totalPages,
            pagesProcessed: pageResults.length,
            pageResults,
            ...(pageFailure ? { pageError: pageFailure } : {}),
          };
        }
      } catch (err) {
        const isRateLimit =
          err instanceof ProviderQuotaExceededError ||
          (err instanceof Error && (err.message.includes('429') || err.message.includes('quota')));
        const statusCode =
          err instanceof ProviderQuotaExceededError
            ? err.statusCode
            : isRateLimit
            ? 429
            : 500;

        await recordIngestionFailureLog({
          providerId: this.ipoAlerts.providerId,
          providerName: this.ipoAlerts.providerName,
          error: err instanceof Error ? err.message : String(err),
          statusCode,
          rateLimited: isRateLimit,
          attemptedAt: fetchedAt,
        });

        failedProviders.push(this.ipoAlerts.providerId);
        detailsMap.ipoAlerts = {
          status: 'error',
          error: err instanceof Error ? err.message : String(err),
        };
      }
    } else if (shouldRunAlerts) {
      const reason = !shouldRunAlerts
        ? 'Skipped outside the subscription schedule'
        : !this.ipoAlerts.isConfigured()
        ? 'API key not configured'
        : 'Quota lockout active';
      failedProviders.push(this.ipoAlerts.providerId);
      detailsMap.ipoAlerts = { status: 'skipped', reason };
    }

    // --------------------------------------------------------------------------
    // 3. POST-INGESTION ACTION SCORE RECALCULATION & RESULT SYNTHESIS
    // --------------------------------------------------------------------------
    if (succeededProviders.length > 0) {
      recalculateAllIpoActionScores().catch((err) =>
        console.warn('[ActionEngine] Post-ingestion recalculation error:', err)
      );

      return {
        success: true,
        providerUsed: succeededProviders.join(', '),
        fallbackOccurred: false,
        recordsProcessed: totalRecordsProcessed,
        timestamp: fetchedAt,
        details: {
          succeededProviders,
          failedProviders,
          ...detailsMap,
        },
      };
    }

    return {
      success: false,
      providerUsed: 'none',
      fallbackOccurred: false,
      fallbackReason: 'All active external providers failed or are locked out. Preserving last valid Neon snapshot.',
      recordsProcessed: 0,
      timestamp: fetchedAt,
      details: {
        succeededProviders,
        failedProviders,
        ...detailsMap,
      },
    };
  }

  private async refreshListedPrices(mode: 'cmp' | 'listing'): Promise<IngestionCycleResult> {
    const fetchedAt = new Date();
    const today = getISTDateString(fetchedAt);
    const details: Record<string, unknown> = { mode, source: 'indian_api_stock', savedQuotes: 0 };
    if (!isDatabaseConfigured() || !this.indianApi.isConfigured()) {
      details.skipped = !isDatabaseConfigured() ? 'Database is not configured' : 'IndianAPI is not configured';
      return { success: false, providerUsed: 'none', fallbackOccurred: false, recordsProcessed: 0, timestamp: fetchedAt, details };
    }

    const quoteTarget = { id: ipos.id, companyName: ipos.companyName, symbol: ipos.symbol };
    const listingTargets = mode === 'listing' && isListingCaptureWindow(fetchedAt)
      ? await db.select(quoteTarget).from(ipos)
        .innerJoin(ipoDates, eq(ipoDates.ipoId, ipos.id))
        .leftJoin(ipoListingResults, eq(ipoListingResults.ipoId, ipos.id))
        .where(and(
          eq(ipos.isArchived, false),
          eq(ipoDates.listingDate, today),
          inArray(ipos.status, ['LISTED', 'CLOSED']),
          sql`COALESCE(${ipoListingResults.listingPrice}, 0) <= 0`,
        )).orderBy(ipos.id).limit(7)
      : [];

    const cmpTargets = mode === 'cmp' ? await db.select(quoteTarget).from(ipos)
      .innerJoin(ipoDates, eq(ipoDates.ipoId, ipos.id))
      .where(and(
        eq(ipos.isArchived, false),
        eq(ipos.status, 'LISTED'),
        gte(ipoDates.listingDate, getDaysPriorIST(today, 15)),
        getISTTimeString(fetchedAt) < '11:30'
          ? lt(ipoDates.listingDate, today)
          : lte(ipoDates.listingDate, today),
      )).orderBy(ipos.id) : [];

    // Listing capture runs separately at 10:15 IST. Keep it to IPOs listing
    // today; CMP refreshes run only at their four configured market slots.
    const listingIds = new Set(listingTargets.map((ipo) => ipo.id));
    const slot = Math.floor(fetchedAt.getTime() / (2 * 60 * 60 * 1000));
    const cmpBatch = Array.from({ length: Math.min(2, cmpTargets.length) }, (_, i) =>
      cmpTargets[(slot * 2 + i) % cmpTargets.length]);
    const quotes = new Map<string, import('@/types/ipo').IpoMarketQuote>();
    const errors: string[] = [];
    for (const ipo of [...listingTargets, ...cmpBatch]) {
      if (!usageTracker.hasQuota(this.indianApi.providerId)) break;
      const listingIpoId = listingIds.has(ipo.id) ? ipo.id : undefined;
      try {
        const quote = await this.indianApi.fetchCurrentPrice(ipo.companyName, ipo.symbol, listingIpoId);
        if (quote) quotes.set(ipo.id, quote);
      } catch (error) {
        errors.push(`${ipo.companyName}: ${error instanceof Error ? error.message : String(error)}`);
        break;
      }
    }
    if (quotes.size) await saveMarketQuoteSnapshot(quotes, { captureListingPrice: mode === 'listing' });
    details.savedQuotes = quotes.size;
    if (errors.length) details.errors = errors;
    return { success: quotes.size > 0 || errors.length === 0, providerUsed: quotes.size ? 'indian_api' : 'none', fallbackOccurred: false, recordsProcessed: quotes.size, timestamp: fetchedAt, details };
  }
}

// Global Singleton Instance
export const fallbackService = new FallbackProviderService();
