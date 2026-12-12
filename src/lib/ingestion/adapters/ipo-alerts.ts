import { BaseIpoProviderAdapter } from './base';
import {
  NormalizedIpoPayload,
  NormalizedGmpPayload,
  NormalizedSubscriptionPayload,
  ProviderQuotaExceededError,
} from '../types';
import { usageTracker } from '../usage-tracker';
import { normalizeIpoAlertsSubscription } from '../subscription-normalizer';

function parseFinancialNumber(value: unknown): number | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  const parsed = Number(String(value).replace(/[₹,\s]/g, '').replace(/(?:INR|crores?|cr\.?|lakh|lakhs)$/i, ''));
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

function objectValue(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function auditNumber(...values: unknown[]): number | null {
  for (const value of values) {
    if (value == null || (typeof value === 'string' && !value.trim())) continue;
    const parsed = Number(String(value).replace(/[₹,]/g, '').replace(/\s*x$/i, '').trim());
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return null;
}

/**
 * ==============================================================================
 * IPO ALERTS PROVIDER ADAPTER (Active Data Provider)
 * ==============================================================================
 * Rules:
 * - Active external data provider.
 * - Reads IPO_ALERTS_KEY from server environment (.env.local).
 * - Never log or expose the key.
 * ==============================================================================
 */
export class IpoAlertsProviderAdapter extends BaseIpoProviderAdapter {
  readonly providerId = 'ipo_alerts';
  readonly providerName = 'IPO Alerts';
  readonly priorityRank = 1;

  private readonly rawPages = new Map<number, { expiresAt: number; promise: Promise<Record<string, unknown>[]> }>();
  private readonly totalPagesByPage = new Map<number, number>();
  private subscriptionPageAudit: {
    page: number;
    returnedRows: number;
    normalizedRows: number;
    rows: Array<{
      companyName: string;
      slug: string;
      normalized: boolean;
      reason?: string;
      totalSubscription: number | null;
      qibSubscription: number | null;
      niiSubscription: number | null;
      retailSubscription: number | null;
      sharesOffered: number | null;
      sharesBid: number | null;
      sourceTimestamp: string | null;
      categoryFieldsPresent: string[];
    }>;
  } | null = null;

  getTotalPages(page: number): number {
    return this.totalPagesByPage.get(page) ?? 0;
  }

  getSubscriptionPageAudit() {
    return this.subscriptionPageAudit;
  }

  private getApiKey(): string | undefined {
    return process.env.IPO_ALERTS_KEY || process.env.IPO_ALERTS_API_KEY;
  }

  isConfigured(): boolean {
    const key = this.getApiKey();
    return Boolean(key && key.trim().length > 0);
  }

  private nextQuotaDay(): Date {
    const [year, month, day] = usageTracker.getTodayDateStr().split('-').map(Number);
    return new Date(Date.UTC(year, month - 1, day + 1, -5, -30));
  }

  private async fetchPage(page: number = 1): Promise<{ items: Record<string, unknown>[]; totalPages: number }> {
    const apiKey = this.getApiKey();
    if (!apiKey) return { items: [], totalPages: 0 };

    const baseUrl = process.env.IPO_ALERTS_BASE_URL || 'https://api.ipoalerts.in';
    // The free plan only allows open IPOs and one record per request. We page
    // those rows across the five subscription slots rather than spending quota
    // on unsupported status filters or on a multi-page burst.
    const url = new URL(`${baseUrl}/ipos`);
    url.searchParams.set('status', 'open');
    url.searchParams.set('limit', '1');
    url.searchParams.set('page', String(page));

    try {
      const reserved = await usageTracker.reserveRequest(this.providerId, { details: { endpoint: 'ipos', status: 'open', page } });
      if (!reserved) {
        throw new ProviderQuotaExceededError(this.providerId, this.nextQuotaDay(), 'IPO Alerts quota or pacing gate is active.', 429);
      }

      const res = await fetch(url, {
        method: 'GET',
        headers: {
          'x-api-key': apiKey,
          'Accept': 'application/json',
          'User-Agent': `${process.env.NEXT_PUBLIC_APP_NAME || 'IPO Deals'}-Ingestion/1.0`,
        },
        signal: AbortSignal.timeout(10000),
      });

      if (res.status === 429 || res.status === 402) {
        const resetAt = usageTracker.getProviderRetryAt(res);
        await usageTracker.lockProvider(this.providerId, resetAt, `IPO Alerts rate limit/quota reached (HTTP ${res.status}).`);
        throw new ProviderQuotaExceededError(this.providerId, resetAt, `IPO Alerts rate limit reached (HTTP ${res.status})`, res.status);
      }

      if (!res.ok) {
        await usageTracker.lockProvider(this.providerId, usageTracker.getProviderRetryAt(res), `IPO Alerts HTTP ${res.status}.`);
        throw new Error(`IPO Alerts API returned HTTP ${res.status}`);
      }

      let json: Record<string, unknown>;
      try {
        json = await res.json() as Record<string, unknown>;
      } catch (error) {
        throw error;
      }
      const list = Array.isArray(json.ipos)
        ? json.ipos
        : Array.isArray(json.data)
        ? json.data
        : Array.isArray(json)
        ? json
        : [];

      const meta = json.meta && typeof json.meta === 'object' ? json.meta as Record<string, unknown> : {};
      const info = typeof meta.info === 'string' ? meta.info.trim() : '';
      if (/provide a valid api key|valid api key is required|upgrade.*plan/i.test(info)) {
        throw new Error(`IPO Alerts access restriction: ${info.slice(0, 200)}`);
      }
      const parsedTotalPages = Number(meta.totalPages);
      const totalPages = Number.isInteger(parsedTotalPages) && parsedTotalPages > 0 ? parsedTotalPages : 1;

      return { items: list as Record<string, unknown>[], totalPages };
    } catch (err) {
      if (err instanceof ProviderQuotaExceededError) throw err;
      await usageTracker.lockProvider(this.providerId, usageTracker.getProviderRetryAt(), 'IPO Alerts request failed.');
      console.warn(`[ipo_alerts] Fetch error for page ${page}:`, err instanceof Error ? err.message : err);
      throw err;
    }
  }

  private fetchRawList(page = 1): Promise<Record<string, unknown>[]> {
    const cached = this.rawPages.get(page);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.promise;
    }

    const promise = this.loadRawList(page).catch((error) => {
      this.rawPages.delete(page);
      throw error;
    });
    this.rawPages.set(page, { expiresAt: Date.now() + 60_000, promise });
    return promise;
  }

  private async loadRawList(page: number): Promise<Record<string, unknown>[]> {
    const result = await this.fetchPage(page);
    this.totalPagesByPage.set(page, result.totalPages);
    return result.items;
  }

  private getSlug(item: Record<string, unknown>): string {
    const companyName = String(item.name || item.company || item.company_name || item.display_name || '');
    return String(item.slug || companyName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, ''));
  }

  async fetchIpos(page = 1): Promise<NormalizedIpoPayload[]> {
    try {
      const allItems = await this.fetchRawList(page);
      const normalized: NormalizedIpoPayload[] = allItems.map((item: Record<string, unknown>) => {
        const companyName = String(
          item.name || item.company || item.company_name || item.display_name || ''
        );
        const symbol = item.symbol ? String(item.symbol) : item.ticker ? String(item.ticker) : undefined;
        const slug = this.getSlug(item);
        const typeStr = String(item.type || item.market_type || item.board || item.category || '').toUpperCase();
        const isSme =
          typeStr === 'SME' ||
          item.is_sme === true ||
          companyName.toLowerCase().includes('sme');

        let priceBandMin: number | undefined = undefined;
        let priceBandMax: number | undefined = undefined;

        if (typeof item.priceRange === 'string') {
          const parts = item.priceRange.split(/[-–]/).map((p) => parseFinancialNumber(p)).filter((n): n is number => n !== undefined);
          if (parts.length === 2) {
            priceBandMin = parts[0];
            priceBandMax = parts[1];
          } else if (parts.length === 1) {
            priceBandMin = parts[0];
            priceBandMax = parts[0];
          }
        } else {
          priceBandMin = parseFinancialNumber(item.min_price ?? item.price_min ?? item.priceBandMin);
          priceBandMax = parseFinancialNumber(item.max_price ?? item.price_max ?? item.priceBandMax ?? item.issue_price);
        }

        const rawStatus = String(item.status || '').toUpperCase();
        const status: 'UPCOMING' | 'OPEN' | 'CLOSED' | 'LISTED' =
          rawStatus === 'UPCOMING'
            ? 'UPCOMING'
            : rawStatus === 'OPEN'
            ? 'OPEN'
            : rawStatus === 'CLOSED'
            ? 'CLOSED'
            : rawStatus === 'LISTED' || item.is_listed === true
            ? 'LISTED'
            // Every request is explicitly status=open. Some free-tier rows omit
            // their status property, so defaulting them to UPCOMING caused the
            // catalog upsert to undo the lifecycle stage.
            : 'OPEN';

        const lotSize =
          item.minQty != null && Number(item.minQty) > 0
            ? Number(item.minQty)
            : item.lot != null && Number(item.lot) > 0
            ? Number(item.lot)
            : item.lot_size != null && Number(item.lot_size) > 0
            ? Number(item.lot_size)
            : undefined;

        const issueSizeCrores = parseFinancialNumber(item.issueSize ?? item.issue_size ?? item.issue_size_cr ?? item.issueSizeCrores);

        const minInvestment = parseFinancialNumber(item.minAmount ?? item.min_investment)
          ?? (lotSize && priceBandMax ? lotSize * priceBandMax : undefined);

        const logoUrl = item.logo ? String(item.logo) : undefined;
        const officialWebsite = item.website || item.companyWebsite || item.company_website || item.official_website;
        const documentUrl = item.prospectusUrl || item.prospectus_url || item.offerDocumentUrl || item.offer_document_url || item.rhpUrl || item.rhp_url || item.drhpUrl || item.drhp_url || item.rhp || item.drhp;
        const documentString = typeof documentUrl === 'string' ? documentUrl : undefined;
        const isDrhp = Boolean(documentString && /drhp/i.test(documentString));
        const rhpUrl = isDrhp ? undefined : documentString;
        const drhpUrl = isDrhp ? documentString : undefined;
        const description = item.about ? String(item.about) : undefined;
        const strengths = Array.isArray(item.strengths) ? (item.strengths as string[]) : undefined;
        const risks = Array.isArray(item.risks) ? (item.risks as string[]) : undefined;

        // Parse schedule events if available
        let allotmentDate: string | undefined = undefined;
        let unblockingDate: string | undefined = undefined;
        let creditToDematDate: string | undefined = undefined;
        let scheduleListingDate: string | undefined = undefined;

        if (Array.isArray(item.schedule)) {
          for (const ev of item.schedule as Array<{ event?: string; date?: string }>) {
            const evName = String(ev.event || '').toLowerCase();
            if (ev.date && typeof ev.date === 'string') {
              if (evName.includes('allotment')) allotmentDate = ev.date;
              else if (evName.includes('refund')) unblockingDate = ev.date;
              else if (evName.includes('credit') || evName.includes('share credit')) creditToDematDate = ev.date;
              else if (evName.includes('listing')) scheduleListingDate = ev.date;
            }
          }
        }

        const offerStartDate = String(item.startDate || item.open_date || item.start_date || '') || undefined;
        const offerEndDate = String(item.endDate || item.close_date || item.end_date || '') || undefined;
        const listingDate = String(item.listingDate || scheduleListingDate || item.listing_date || '') || undefined;

        return {
          companyName,
          symbol,
          isin: item.isin ? String(item.isin) : undefined,
          slug,
          category: isSme ? 'SME' : 'MAINBOARD',
          status,
          priceBandMin,
          priceBandMax,

          lotSize,
          minInvestment,
          issueSizeCrores,
          freshIssueCrores: parseFinancialNumber(item.freshIssue ?? item.fresh_issue ?? item.fresh_issue_size ?? item.fresh_issue_cr),
          ofsCrores: parseFinancialNumber(item.ofs ?? item.ofs_amount ?? item.ofs_size ?? item.offer_for_sale ?? item.ofs_cr),
          faceValue: parseFinancialNumber(item.faceValue ?? item.face_value),
          listingExchange: typeof (item.listingExchange ?? item.listing_exchange ?? item.exchange) === 'string'
            ? String(item.listingExchange ?? item.listing_exchange ?? item.exchange) : undefined,
          registrar: typeof (item.registrarName ?? item.registrar_name ?? item.registrar) === 'string'
            ? String(item.registrarName ?? item.registrar_name ?? item.registrar) : undefined,
          registrarUrl: typeof (item.registrarUrl ?? item.registrar_url) === 'string'
            ? String(item.registrarUrl ?? item.registrar_url) : undefined,
          officialWebsite: typeof officialWebsite === 'string' ? officialWebsite : undefined,
          rhpUrl,
          drhpUrl,
          logoUrl,
          description,
          strengths,
          risks,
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
      if (err instanceof ProviderQuotaExceededError) throw err;
      throw new Error(`IPO Alerts fetch failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async fetchGmpData(): Promise<NormalizedGmpPayload[]> { return []; }

  async fetchSubscriptionData(companySlug?: string): Promise<NormalizedSubscriptionPayload[]> {
    const rows = await this.fetchSubscriptionPage(1);
    return companySlug ? rows.filter((row) => row.companySlug === companySlug) : rows;
  }

  async fetchSubscriptionPage(page = 1): Promise<NormalizedSubscriptionPayload[]> {
    const rawRows = await this.fetchRawList(page);
    const normalizedRows = rawRows.map((item) => normalizeIpoAlertsSubscription(item, this.providerId));
    this.subscriptionPageAudit = {
      page,
      returnedRows: rawRows.length,
      normalizedRows: normalizedRows.filter((item): item is NormalizedSubscriptionPayload => item !== null).length,
      rows: rawRows.map((item, index) => {
        const name = String(item.name || item.company || item.company_name || item.display_name || 'Unknown IPO').trim();
        const category = objectValue(item.subscription ?? item.subscriptionData ?? item.subscription_data);
        const categories = objectValue(category.categories ?? category.categoryBreakdown ?? category.category_breakdown ?? item.categories);
        const categoryFieldsPresent = Object.entries({
          qib: [categories.qib, categories.QIB, category.qib, category.qibSubscription, category.qib_subscription, item.qib, item.qibSubscription, item.qib_subscription],
          nii: [categories.nii, categories.NII, category.nii, category.niiSubscription, category.nii_subscription, item.nii, item.niiSubscription, item.nii_subscription],
          bnii: [categories.bnii, categories.BNII, category.bnii, category.bniiSubscription, item.bnii],
          snii: [categories.snii, categories.SNII, category.snii, category.sniiSubscription, item.snii],
          retail: [categories.retail, categories.Retail, category.retail, category.retailSubscription, category.retail_subscription, item.retail, item.retailSubscription, item.retail_subscription],
          employee: [categories.employee, category.employee, category.employeeSubscription, item.employee],
          shareholder: [categories.shareholder, category.shareholder, category.shareholderSubscription, item.shareholder],
        }).filter(([, values]) => values.some((value) => value != null && value !== '')).map(([name]) => name);
        const normalized = normalizedRows[index];
        return {
          companyName: name.slice(0, 255),
          slug: this.getSlug(item).slice(0, 255),
          normalized: normalized !== null,
          ...(normalized === null ? { reason: 'Missing overall multiple and bid/offered share totals' } : {}),
          totalSubscription: normalized?.totalSubscription ?? auditNumber(category.timesSubscribed, category.times_subscribed, category.total, category.overall, category.overall_subscription, item.timesSubscribed, item.times_subscribed, item.overall_subscription),
          qibSubscription: normalized?.qibSubscription ?? auditNumber(categories.qib, categories.QIB, category.qib, category.qib_subscription, item.qib, item.qib_subscription),
          niiSubscription: normalized?.niiSubscription ?? auditNumber(categories.nii, categories.NII, category.nii, category.nii_subscription, item.nii, item.nii_subscription),
          retailSubscription: normalized?.retailSubscription ?? auditNumber(categories.retail, categories.Retail, category.retail, category.retail_subscription, item.retail, item.retail_subscription),
          sharesOffered: normalized?.sharesOffered ?? auditNumber(category.noOfSharesOffered, category.no_of_shares_offered, category.shares_offered, item.noOfSharesOffered),
          sharesBid: normalized?.sharesBid ?? auditNumber(category.noOfsharesBid, category.noOfSharesBid, category.no_of_shares_bid, item.noOfsharesBid),
          sourceTimestamp: normalized?.snapshotTimestamp.toISOString() ?? null,
          categoryFieldsPresent,
        };
      }),
    };
    return normalizedRows.filter((item): item is NormalizedSubscriptionPayload => item !== null);
  }
}
