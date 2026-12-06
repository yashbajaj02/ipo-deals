import { BaseIpoProviderAdapter } from './base';
import {
  NormalizedIpoPayload,
  NormalizedGmpPayload,
  NormalizedSubscriptionPayload,
  ProviderQuotaExceededError,
  ProviderUnavailableError,
} from '../types';
import { usageTracker } from '../usage-tracker';

/**
 * ==============================================================================
 * IPO GURU PROVIDER ADAPTER (Active Data Provider)
 * ==============================================================================
 * Verified Endpoint:
 * - https://www.ipoguru.in/api/v2/ipos
 * - Authentication: X-API-KEY header
 * ==============================================================================
 */
function getSubscriptionNumber(source: Record<string, unknown>, ...keys: string[]): number | undefined {
  for (const key of keys) {
    const value = source[key];
    const numericValue = typeof value === 'string' ? Number(value.replace(/,/g, '').replace(/[x%]$/i, '').trim()) : Number(value);
    if (value !== null && value !== undefined && value !== '' && Number.isFinite(numericValue) && numericValue >= 0) {
      return numericValue;
    }
  }
  return undefined;
}

function getQuotaPercent(source: Record<string, unknown>, category: string): number | undefined {
  return getSubscriptionNumber(source, `${category}_quota_percent`, `${category}_quota`);
}

export class IpoGuruProviderAdapter extends BaseIpoProviderAdapter {
  readonly providerId = 'ipo_guru';
  readonly providerName = 'IPO Guru';
  readonly priorityRank = 1;

  private cachedRawData: { timestamp: number; data: Record<string, unknown>[] } | null = null;
  private pendingFetch: Promise<Record<string, unknown>[]> | null = null;

  private getApiKey(): string | undefined {
    return process.env.IPO_GURU_KEY || process.env.IPO_GURU_API_KEY;
  }

  isConfigured(): boolean {
    const key = this.getApiKey();
    return Boolean(key && key.trim().length > 0);
  }

  private async fetchRawList(): Promise<Record<string, unknown>[]> {
    // Reuse payload if fetched within the last 30 seconds (single cycle deduplication)
    if (this.cachedRawData && Date.now() - this.cachedRawData.timestamp < 30000) {
      return this.cachedRawData.data;
    }

    // Share in-flight request if another caller is already fetching right now
    if (this.pendingFetch) {
      return this.pendingFetch;
    }

    const fetchPromise = this.doFetchRawList();
    this.pendingFetch = fetchPromise;
    try {
      const data = await fetchPromise;
      return data;
    } finally {
      this.pendingFetch = null;
    }
  }

  private async doFetchRawList(): Promise<Record<string, unknown>[]> {
    // Reuse payload if fetched within the last 30 seconds (single cycle deduplication)
    if (this.cachedRawData && Date.now() - this.cachedRawData.timestamp < 30000) {
      return this.cachedRawData.data;
    }

    const apiKey = this.getApiKey();
    if (!apiKey) {
      throw new ProviderUnavailableError(
        this.providerId,
        'IPO Guru API key is not configured in .env.local (IPO_GURU_KEY).'
      );
    }

    const apiUrl = process.env.IPO_GURU_API_URL || 'https://www.ipoguru.in/api/v2/ipos';

    try {
      await usageTracker.recordRequest(this.providerId);
      const response = await fetch(apiUrl, {
        method: 'GET',
        headers: {
          'X-API-KEY': apiKey,
          'Accept': 'application/json',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        },
        signal: AbortSignal.timeout(30000), // 30s timeout
      });

      // Handle Rate Limit / Quota Exceeded (429 / 402)
      if (response.status === 429 || response.status === 402) {
        const retryAfterHeader = response.headers.get('Retry-After');
        const retryAfterSeconds = retryAfterHeader ? parseInt(retryAfterHeader, 10) : 60;
        const resetAt = new Date(Date.now() + retryAfterSeconds * 1000);

        await usageTracker.lockProvider(
          this.providerId,
          resetAt,
          `IPO Guru rate limit/quota reached (HTTP ${response.status}).`
        );

        throw new ProviderQuotaExceededError(
          this.providerId,
          resetAt,
          `IPO Guru rate limit/quota reached (HTTP ${response.status}). Switching to fallback.`,
          response.status
        );
      }

      // Check X-RateLimit-Remaining header
      const rateLimitRemaining =
        response.headers.get('x-ratelimit-remaining') || response.headers.get('X-RateLimit-Remaining');
      if (rateLimitRemaining === '0') {
        const retryAfterHeader = response.headers.get('Retry-After');
        const retryAfterSeconds = retryAfterHeader ? parseInt(retryAfterHeader, 10) : 60;
        const resetAt = new Date(Date.now() + retryAfterSeconds * 1000);
        await usageTracker.lockProvider(
          this.providerId,
          resetAt,
          'IPO Guru header indicates X-RateLimit-Remaining is 0.'
        );
      }

      if (!response.ok) {
        const errorBody = await response.text().catch(() => '');
        throw new Error(`IPO Guru API responded with HTTP status ${response.status}: ${errorBody.substring(0, 200)}`);
      }

      const json = await response.json();

      const rawList: Record<string, unknown>[] = Array.isArray(json)
        ? json
        : Array.isArray(json.data)
        ? json.data
        : Array.isArray(json.ipos)
        ? json.ipos
        : Array.isArray(json.results)
        ? json.results
        : [];

      this.cachedRawData = {
        timestamp: Date.now(),
        data: rawList,
      };

      return rawList;
    } catch (err) {
      if (err instanceof ProviderQuotaExceededError) {
        throw err;
      }
      throw new Error(`IPO Guru fetch failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async fetchIpos(): Promise<NormalizedIpoPayload[]> {
    try {
      const rawList = await this.fetchRawList();

      const normalized: NormalizedIpoPayload[] = rawList.map((item: Record<string, unknown>) => {
        const companyName = String(
          item.name || item.display_name || item.company_name || item.company || item.ipo_name || ''
        );
        const symbol = item.symbol ? String(item.symbol) : undefined;
        const slug = String(
          item.slug || companyName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '')
        );
        const typeStr = String(item.type || item.category || '').toUpperCase();
        const isSme =
          typeStr === 'SME' ||
          item.is_sme === true ||
          item.market_type === 'SME' ||
          companyName.toLowerCase().includes('sme');

        let priceBandMin: number | undefined = undefined;
        let priceBandMax: number | undefined = undefined;

        if (item.price_min != null && !isNaN(Number(item.price_min))) {
          priceBandMin = Number(item.price_min);
        }
        if (item.price_max != null && !isNaN(Number(item.price_max))) {
          priceBandMax = Number(item.price_max);
        } else if (item.issue_price != null && !isNaN(Number(item.issue_price))) {
          priceBandMax = Number(item.issue_price);
        }

        if ((priceBandMin === undefined || priceBandMax === undefined) && typeof item.price_band === 'string') {
          const parts = item.price_band.split('-').map((s) => parseFloat(s.trim()));
          if (parts.length === 2 && !isNaN(parts[0]) && !isNaN(parts[1])) {
            if (priceBandMin === undefined) priceBandMin = parts[0];
            if (priceBandMax === undefined) priceBandMax = parts[1];
          } else if (parts.length === 1 && !isNaN(parts[0])) {
            if (priceBandMin === undefined) priceBandMin = parts[0];
            if (priceBandMax === undefined) priceBandMax = parts[0];
          }
        }

        const rawStatus = String(item.status || '').toUpperCase();
        const status: 'UPCOMING' | 'OPEN' | 'CLOSED' | 'LISTED' =
          rawStatus === 'LISTED' || item.is_listed === true ? 'LISTED'
          : rawStatus === 'OPEN' ? 'OPEN'
          : rawStatus === 'CLOSED' ? 'CLOSED'
          : 'UPCOMING';

        const lotSize = item.lot_size != null && Number(item.lot_size) > 0
          ? Number(item.lot_size)
          : item.lot != null && Number(item.lot) > 0
          ? Number(item.lot)
          : undefined;

        const issueSizeCrores = item.issue_size != null && !isNaN(Number(item.issue_size))
          ? Number(item.issue_size)
          : undefined;

        const issuePrice = item.issue_price != null && !isNaN(Number(item.issue_price))
          ? Number(item.issue_price)
          : undefined;

        const listingPrice = item.listing_price != null && !isNaN(Number(item.listing_price))
          ? Number(item.listing_price)
          : undefined;

        const faceValue = item.face_value != null && !isNaN(Number(item.face_value))
          ? Number(item.face_value)
          : undefined;

        const minInvestment = item.min_investment != null && !isNaN(Number(item.min_investment))
          ? Number(item.min_investment)
          : lotSize && priceBandMax
          ? lotSize * priceBandMax
          : undefined;

        const freshIssueCrores =
          item.fresh_issue != null && !isNaN(Number(item.fresh_issue))
            ? Number(item.fresh_issue)
            : item.fresh_issue_cr != null && !isNaN(Number(item.fresh_issue_cr))
            ? Number(item.fresh_issue_cr)
            : undefined;

        const ofsCrores =
          item.ofs != null && !isNaN(Number(item.ofs))
            ? Number(item.ofs)
            : item.ofs_cr != null && !isNaN(Number(item.ofs_cr))
            ? Number(item.ofs_cr)
            : undefined;

        const retailQuotaPercent =
          item.retail_quota != null && !isNaN(Number(item.retail_quota))
            ? Number(item.retail_quota)
            : item.retail_quota_percent != null && !isNaN(Number(item.retail_quota_percent))
            ? Number(item.retail_quota_percent)
            : undefined;

        const qibQuotaPercent =
          item.qib_quota != null && !isNaN(Number(item.qib_quota))
            ? Number(item.qib_quota)
            : item.qib_quota_percent != null && !isNaN(Number(item.qib_quota_percent))
            ? Number(item.qib_quota_percent)
            : undefined;

        const niiQuotaPercent =
          item.nii_quota != null && !isNaN(Number(item.nii_quota))
            ? Number(item.nii_quota)
            : item.nii_quota_percent != null && !isNaN(Number(item.nii_quota_percent))
            ? Number(item.nii_quota_percent)
            : item.hni_quota != null && !isNaN(Number(item.hni_quota))
            ? Number(item.hni_quota)
            : undefined;

        const drhpUrl = item.drhp ? String(item.drhp) : item.drhp_url ? String(item.drhp_url) : undefined;
        const rhpUrl = item.rhp ? String(item.rhp) : item.rhp_url ? String(item.rhp_url) : undefined;
        const listingExchange = item.exchange
          ? String(item.exchange)
          : item.listing_exchange
          ? String(item.listing_exchange)
          : undefined;
        const registrar = item.registrar
          ? String(item.registrar)
          : item.registrar_name
          ? String(item.registrar_name)
          : undefined;

        const datesObj = item.dates && typeof item.dates === 'object' ? (item.dates as Record<string, unknown>) : null;

        const offerStartDate = String(
          item.open_date ||
            item.start_date ||
            item.bidding_start_date ||
            item.bidding_start ||
            item.offer_start_date ||
            datesObj?.open_date ||
            datesObj?.start_date ||
            ''
        ) || undefined;

        const offerEndDate = String(
          item.close_date ||
            item.end_date ||
            item.bidding_end_date ||
            item.bidding_end ||
            item.offer_end_date ||
            datesObj?.close_date ||
            datesObj?.end_date ||
            ''
        ) || undefined;

        const allotmentDate = String(
          item.allotment_date ||
            item.allotment ||
            item.allotment_finalization_date ||
            datesObj?.allotment_date ||
            datesObj?.allotment ||
            ''
        ) || undefined;

        const unblockingDate = String(
          item.unblocking_date ||
            item.unblock_date ||
            item.refund_date ||
            datesObj?.unblocking_date ||
            datesObj?.refund_date ||
            ''
        ) || undefined;

        const creditToDematDate = String(
          item.credit_to_demat_date ||
            item.credit_date ||
            item.demat_date ||
            datesObj?.credit_to_demat_date ||
            datesObj?.demat_date ||
            ''
        ) || undefined;

        const listingDate = String(
          item.listing_date ||
            item.listing ||
            item.tentative_listing_date ||
            datesObj?.listing_date ||
            datesObj?.listing ||
            ''
        ) || undefined;

        const images = item.images as { logo?: unknown } | undefined;
        const logo = item.logo ?? item.logo_url ?? images?.logo;
        const logoUrl = typeof logo === 'string' && logo.trim() ? logo.trim() : undefined;
        const description = item.about
          ? String(item.about)
          : item.description
          ? String(item.description)
          : item.overview
          ? String(item.overview)
          : undefined;
        const strengths = Array.isArray(item.strengths) ? (item.strengths as string[]) : undefined;
        const risks = Array.isArray(item.risks) ? (item.risks as string[]) : undefined;

        return {
          companyName,
          symbol,
          isin: item.isin ? String(item.isin) : undefined,
          slug,
          category: isSme ? 'SME' : 'MAINBOARD',
          status,
          priceBandMin,
          priceBandMax,
          issuePrice,
          lotSize,
          minInvestment,
          issueSizeCrores,
          freshIssueCrores,
          ofsCrores,
          faceValue,
          retailQuotaPercent,
          qibQuotaPercent,
          niiQuotaPercent,
          drhpUrl,
          rhpUrl,
          listingExchange,
          registrar,
          logoUrl,
          description,
          strengths,
          risks,
          listingPrice,
          currentPrice: Number(item.cmp) > 0 ? Number(item.cmp) : undefined,
          dates: {
            offerStartDate,
            offerEndDate,
            allotmentDate,
            unblockingDate,
            creditToDematDate,
            listingDate,
          },
        };
      });

      return this.filterValidCategories(normalized);
    } catch (err) {
      if (err instanceof ProviderQuotaExceededError) {
        throw err;
      }
      throw new Error(`IPO Guru fetch failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async fetchGmpData(companySlug?: string): Promise<NormalizedGmpPayload[]> {
    try {
      const apiKey = this.getApiKey();
      if (!apiKey) return [];
      const apiRoot = (process.env.IPO_GURU_API_URL || 'https://www.ipoguru.in/api/v2').replace(/\/ipos\/?$/, '');
      await usageTracker.recordRequest(this.providerId, { details: { endpoint: 'gmp' } });
      const response = await fetch(`${apiRoot}/gmp`, {
        method: 'GET',
        headers: { 'X-API-KEY': apiKey, Accept: 'application/json' },
        signal: AbortSignal.timeout(30000),
      });
      if (response.status === 429 || response.status === 402) {
        const resetAt = new Date(Date.now() + (Number(response.headers.get('Retry-After')) || 60) * 1000);
        await usageTracker.lockProvider(this.providerId, resetAt, `IPO Guru GMP endpoint rate/quota limit (HTTP ${response.status})`);
        throw new ProviderQuotaExceededError(this.providerId, resetAt, 'IPO Guru GMP endpoint is unavailable on the current quota', response.status);
      }
      if (!response.ok) throw new Error(`IPO Guru GMP endpoint returned HTTP ${response.status}`);
      const body = await response.json() as { data?: Record<string, unknown>[]; ipos?: Record<string, unknown>[] };
      const rawList = Array.isArray(body.data) ? body.data : Array.isArray(body.ipos) ? body.ipos : [];

      const results: NormalizedGmpPayload[] = [];

      for (const item of rawList) {
        if (companySlug && item.slug !== companySlug) continue;
        if (item.is_listed === true || String(item.status).toLowerCase() === 'listed') continue;
        if (item.gmp == null && item.gmp_amount == null) continue;

        const companyName = String(item.name || item.display_name || item.company_name || '');
        const slug = String(item.slug || companyName.toLowerCase().replace(/[^a-z0-9]+/g, '-'));

        const gmpObj = (item.gmp && typeof item.gmp === 'object') ? (item.gmp as Record<string, unknown>) : null;

        const rawAmount = gmpObj?.price ?? item.gmp_amount ?? item.gmp;
        if ((typeof rawAmount !== 'number' && typeof rawAmount !== 'string') ||
            String(rawAmount).trim() === '') continue;
        const gmpAmount = Number(rawAmount);
        if (!Number.isFinite(gmpAmount)) continue;

        let maxPrice = Number(item.price_max || item.issue_price || item.price || 0);
        if (!maxPrice && typeof item.price_band === 'string') {
          const parts = item.price_band.split('-');
          maxPrice = parseFloat(parts[parts.length - 1].trim()) || 0;
        }

        let gmpPercentage: number | undefined = undefined;
        const reportedPercentage = String(gmpObj?.percentage ?? '').trim().replace(/%$/, '');
        if (reportedPercentage && Number.isFinite(Number(reportedPercentage))) {
          gmpPercentage = Number(reportedPercentage);
        } else if (item.gmp_percent != null && !isNaN(Number(item.gmp_percent))) {
          gmpPercentage = Number(item.gmp_percent);
        } else if (maxPrice > 0) {
          gmpPercentage = (gmpAmount / maxPrice) * 100;
        }

        let estimatedListingPrice: number | undefined = undefined;
        if (gmpObj && gmpObj.estimated_listing_price != null && !isNaN(Number(gmpObj.estimated_listing_price))) {
          estimatedListingPrice = Number(gmpObj.estimated_listing_price);
        } else if (item.estimated_listing_price != null && !isNaN(Number(item.estimated_listing_price))) {
          estimatedListingPrice = Number(item.estimated_listing_price);
        } else if (maxPrice > 0) {
          estimatedListingPrice = maxPrice + gmpAmount;
        }

        const timestampStr = gmpObj?.updated_at || item.updated_at;
        const sourceTimestamp = timestampStr ? new Date(String(timestampStr)) : new Date();

        results.push({
          companySlug: slug,
          gmpAmount,
          gmpPercentage: gmpPercentage ?? 0,
          estimatedListingPrice,
          sourceTimestamp,
          providerId: this.providerId,
        });
      }

      return results;
    } catch (err) {
      if (err instanceof ProviderQuotaExceededError) throw err;
      return [];
    }
  }

  async fetchSubscriptionData(companySlug?: string): Promise<NormalizedSubscriptionPayload[]> {
    // Free tier does not include /subscription (HTTP 402). Category/total
    // subscription data is supplied by Upstox or IPO Alerts instead.
    return [];
    /*
    try {
      const rawList = await this.fetchRawList();
      const resultsBySlug = new Map<string, NormalizedSubscriptionPayload>();

      // Preserve any category or total subscription values returned in the catalog response.
      for (const item of rawList) {
        if (companySlug && item.slug !== companySlug) continue;
        const subscription = item.subscription && typeof item.subscription === 'object'
          ? item.subscription as Record<string, unknown>
          : {};
        const qib = getSubscriptionNumber(item, 'qib') ?? getSubscriptionNumber(subscription, 'qib', 'QIB');
        const nii = getSubscriptionNumber(item, 'nii') ?? getSubscriptionNumber(subscription, 'nii', 'NII');
        const bNii = getSubscriptionNumber(item, 'b_nii', 'bNii', 'b_nii_subscription') ?? getSubscriptionNumber(subscription, 'b_nii', 'bNii');
        const sNii = getSubscriptionNumber(item, 's_nii', 'sNii', 's_nii_subscription') ?? getSubscriptionNumber(subscription, 's_nii', 'sNii');
        const retail = getSubscriptionNumber(item, 'retail') ?? getSubscriptionNumber(subscription, 'retail', 'RII');
        const employee = getSubscriptionNumber(item, 'employee') ?? getSubscriptionNumber(subscription, 'employee');
        const shareholder = getSubscriptionNumber(item, 'shareholder') ?? getSubscriptionNumber(subscription, 'shareholder');
        const companyName = String(item.name || item.display_name || item.company_name || '');
        const slug = String(item.slug || companyName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, ''));
        const rootCategoryInputs = [
          { value: qib, quota: getQuotaPercent(item, 'qib') },
          { value: nii, quota: getQuotaPercent(item, 'nii') },
          { value: retail, quota: getQuotaPercent(item, 'retail') },
        ];
        const rootQuotaTotal = rootCategoryInputs.reduce((sum, entry) => sum + (entry.quota || 0), 0);
        const calculatedRootTotal = rootQuotaTotal >= 99.5 && rootCategoryInputs.every((entry) => entry.value !== undefined && entry.quota !== undefined)
          ? rootCategoryInputs.reduce((sum, entry) => sum + entry.value! * entry.quota!, 0) / rootQuotaTotal
          : undefined;
        const rawTotal = getSubscriptionNumber(item, 'subscription_total', 'total_subscription') ??
          (typeof item.subscription === 'number' || typeof item.subscription === 'string'
            ? getSubscriptionNumber(item, 'subscription')
            : getSubscriptionNumber(subscription, 'timesSubscribed', 'total', 'overall', 'total_subscription'));
        const total = calculatedRootTotal ?? rawTotal;
        if (!slug || total === undefined) continue;
        resultsBySlug.set(slug, {
          companySlug: slug,
          snapshotTimestamp: (subscription.updated_at || item.updated_at) ? new Date(String(subscription.updated_at || item.updated_at)) : new Date(),
          qibSubscription: qib,
          niiSubscription: nii,
          bNiiSubscription: bNii,
          sNiiSubscription: sNii,
          retailSubscription: retail,
          employeeSubscription: employee,
          shareholderSubscription: shareholder,
          totalSubscription: total,
          providerId: this.providerId,
        });
      }

      // IPO Guru's Standard+ subscription endpoint publishes category bid counts.
      // Query one currently open IPO per 3-hour market cycle to stay inside the
      // 50/day app cap and preserve the 18-request recovery reserve.
      const openIpos = rawList.filter((item) => String(item.status || '').toLowerCase() === 'open');
      if (!companySlug && openIpos.length && !usageTracker.isFeatureDisabled(this.providerId, 'category_subscription') && usageTracker.getNormalRequestsRemaining(this.providerId) > 0) {
        const cycle = Math.floor(Date.now() / (3 * 60 * 60 * 1000)) % 8;
        const selected = openIpos[cycle % openIpos.length];
        const companyName = String(selected.name || selected.display_name || selected.company_name || '');
        const slug = String(selected.slug || companyName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, ''));
        if (slug && usageTracker.hasQuota(this.providerId)) {
          const waitMs = usageTracker.getRequestPacingDelayMs(this.providerId);
          if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
          if (usageTracker.hasQuota(this.providerId)) {
            const apiKey = this.getApiKey();
            const configuredUrl = process.env.IPO_GURU_API_URL || 'https://www.ipoguru.in/api/v2/ipos';
            const apiRoot = configuredUrl.replace(/\/ipos\/?$/, '');
            const url = `${apiRoot}/ipos/${encodeURIComponent(slug)}/subscription`;
            await usageTracker.recordRequest(this.providerId, { details: { endpoint: 'subscription', slug } });
            const response = await fetch(url, {
              method: 'GET',
              headers: { 'X-API-KEY': apiKey!, Accept: 'application/json' },
              signal: AbortSignal.timeout(30000),
            });
            if (response.status === 429) {
              const retryAfter = Number(response.headers.get('Retry-After')) || 60;
              await usageTracker.lockProvider(this.providerId, new Date(Date.now() + retryAfter * 1000), 'IPO Guru subscription endpoint was rate-limited.');
            } else if (response.ok) {
              const json = await response.json() as Record<string, unknown>;
              const data = (json.data && typeof json.data === 'object' ? json.data : json) as Record<string, unknown>;
              const summary = data.summary && typeof data.summary === 'object' ? data.summary as Record<string, unknown> : {};
              const categories = Array.isArray(data.categories) ? data.categories as Record<string, unknown>[] : [];
              const findCategory = (...keys: string[]) => categories.find((entry) => keys.includes(String(entry.key || '').toUpperCase()));
              const categoryValue = (...keys: string[]) => {
                const category = findCategory(...keys);
                return category ? getSubscriptionNumber(category, 'times_value', 'times') : undefined;
              };
              const qib = categoryValue('QIB') ?? getSubscriptionNumber(summary, 'qib');
              const niiCategory = findCategory('NII');
              const nii = categoryValue('NII') ?? getSubscriptionNumber(summary, 'nii');
              const retail = categoryValue('RETAIL') ?? getSubscriptionNumber(summary, 'retail');
              const employee = categoryValue('EMPLOYEE') ?? getSubscriptionNumber(summary, 'employee');
              const shareholder = categoryValue('SHAREHOLDER') ?? getSubscriptionNumber(summary, 'shareholder');
              const niiSubcategories = niiCategory && Array.isArray(niiCategory.sub_categories)
                ? niiCategory.sub_categories as Record<string, unknown>[]
                : [];
              const subCategoryValue = (...keys: string[]) => {
                const category = niiSubcategories.find((entry) => keys.includes(String(entry.key || '').toUpperCase()));
                return category ? getSubscriptionNumber(category, 'times_value', 'times') : undefined;
              };
              const denominatorCategories = categories.filter((entry) => ['QIB', 'NII', 'RETAIL', 'EMPLOYEE', 'SHAREHOLDER'].includes(String(entry.key || '').toUpperCase()));
              const hasCompleteCategoryCounts = denominatorCategories.length > 0 && denominatorCategories.every((entry) =>
                getSubscriptionNumber(entry, 'shares_applied') !== undefined && getSubscriptionNumber(entry, 'shares_offered') !== undefined,
              );
              const bidShares = denominatorCategories.reduce((sum, entry) => sum + (getSubscriptionNumber(entry, 'shares_applied') || 0), 0);
              const offeredShares = denominatorCategories.reduce((sum, entry) => sum + (getSubscriptionNumber(entry, 'shares_offered') || 0), 0);
              const totalCategoryRow = findCategory('TOTAL');
              const totalOfferedBySource = totalCategoryRow ? getSubscriptionNumber(totalCategoryRow, 'shares_offered') : undefined;
              const categoryCountsCoverIssue = totalOfferedBySource === undefined || Math.abs(totalOfferedBySource - offeredShares) <= Math.max(1, totalOfferedBySource * 0.001);
              const calculatedTotal = hasCompleteCategoryCounts && categoryCountsCoverIssue && offeredShares > 0 ? bidShares / offeredShares : undefined;
              const totalSubscription = calculatedTotal ?? getSubscriptionNumber(summary, 'total') ?? categoryValue('TOTAL');
              if (totalSubscription !== undefined) {
                resultsBySlug.set(slug, {
                  companySlug: slug,
                  snapshotTimestamp: summary.updated_at ? new Date(String(summary.updated_at)) : new Date(),
                  qibSubscription: qib,
                  niiSubscription: nii,
                  bNiiSubscription: subCategoryValue('BNII', 'B_NII'),
                  sNiiSubscription: subCategoryValue('SNII', 'S_NII'),
                  retailSubscription: retail,
                  employeeSubscription: employee,
                  shareholderSubscription: shareholder,
                  totalSubscription,
                  providerId: this.providerId,
                });
              }
            } else if (response.status === 402) {
              await usageTracker.disableFeatureUntilNextQuotaDay(this.providerId, 'category_subscription', 'The API key plan does not include category-wise IPO subscription data.');
              console.warn('[ipo_guru] Category-wise subscription requires a plan with the subscription scope.');
            }
          }
        }
      }

      return [...resultsBySlug.values()];
    } catch (err) {
      if (err instanceof ProviderQuotaExceededError) throw err;
      return [];
    }
    */
  }
}

