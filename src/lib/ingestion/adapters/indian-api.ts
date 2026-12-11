import { BaseIpoProviderAdapter } from './base';
import { NormalizedGmpPayload, NormalizedIpoPayload, NormalizedSubscriptionPayload, ProviderQuotaExceededError, ProviderUnavailableError } from '../types';
import { usageTracker } from '../usage-tracker';
import type { IpoMarketQuote } from '@/types/ipo';
import { normalizeCompanyIdentity } from '../canonical';

type Row = Record<string, unknown>;

function asRecord(value: unknown): Row {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function number(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(String(value).replace(/[,₹]/g, '').replace(/\s*(?:Cr|crore)s?\.?$/i, '').trim());
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function nonNegativeNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(String(value).replace(/[,₹]/g, '').replace(/\s*(?:Cr|crore)s?\.?$/i, '').trim());
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function date(value: unknown): string | null {
  if (!value) return null;
  const parsed = new Date(String(value));
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString().slice(0, 10) : null;
}

function rows(body: unknown): Array<{ row: Row; bucket: string }> {
  if (Array.isArray(body)) return body.filter((item): item is Row => !!item && typeof item === 'object').map((row) => ({ row, bucket: '' }));
  if (!body || typeof body !== 'object') return [];
  const data = body as Row;
  const result: Array<{ row: Row; bucket: string }> = [];
  for (const bucket of ['upcoming', 'open', 'closed', 'listed']) {
    const items = data[bucket];
    if (Array.isArray(items)) for (const row of items) if (row && typeof row === 'object') result.push({ row: row as Row, bucket });
  }
  if (result.length) return result;
  const items = Array.isArray(data.ipos) ? data.ipos : Array.isArray(data.data) ? data.data : [];
  return items.filter((item): item is Row => !!item && typeof item === 'object').map((row) => ({ row, bucket: '' }));
}

export class IndianApiProviderAdapter extends BaseIpoProviderAdapter {
  readonly providerId = 'indian_api';
  readonly providerName = 'IndianAPI IPO Catalog';
  readonly priorityRank = 2;

  isConfigured(): boolean { return Boolean(process.env.INDIAN_API_KEY?.trim()); }

  async fetchIpos(): Promise<NormalizedIpoPayload[]> {
    const key = process.env.INDIAN_API_KEY?.trim();
    if (!key) throw new ProviderUnavailableError(this.providerId, 'INDIAN_API_KEY is not configured.');
    if (!usageTracker.hasQuota(this.providerId)) throw new ProviderQuotaExceededError(this.providerId, this.nextReset(), 'IndianAPI daily cap reached.');
    if (!await usageTracker.reserveRequest(this.providerId, { details: { endpoint: 'ipo' } })) {
      throw new ProviderQuotaExceededError(this.providerId, this.nextReset(), 'IndianAPI daily cap reached.');
    }

    // One bulk request. On any error, leave existing Neon data untouched and
    // wait for the next scheduled day instead of retrying.
    const url = `${(process.env.INDIAN_API_BASE_URL || 'https://stock.indianapi.in').replace(/\/$/, '')}/ipo`;
    let response: Response;
    try {
      response = await fetch(url, { headers: { 'X-API-Key': key, Accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
    } catch (error) {
      await usageTracker.lockProvider(this.providerId, this.nextReset(), 'IndianAPI request failed; retry deferred until next IST day.');
      throw error;
    }
    if (!response.ok) {
      await usageTracker.lockProvider(this.providerId, this.nextReset(), `IndianAPI HTTP ${response.status}; retry deferred until next IST day.`);
      throw new Error(`IndianAPI returned HTTP ${response.status}`);
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch (error) {
      await usageTracker.lockProvider(this.providerId, this.nextReset(), 'IndianAPI returned invalid JSON; retry deferred until next IST day.');
      throw error;
    }
    return this.filterValidCategories(rows(body).map(({ row, bucket }) => this.normalize(row, bucket)).filter((item): item is NormalizedIpoPayload => item !== null));
  }

  async fetchCurrentPrice(companyName: string, symbol?: string | null): Promise<IpoMarketQuote | null> {
    const key = process.env.INDIAN_API_KEY?.trim();
    if (!key) throw new ProviderUnavailableError(this.providerId, 'INDIAN_API_KEY is not configured.');
    if (!usageTracker.hasQuota(this.providerId)) throw new ProviderQuotaExceededError(this.providerId, this.nextReset(), 'IndianAPI daily cap reached.');
    const nameUrl = new URL(`${(process.env.INDIAN_API_BASE_URL || 'https://stock.indianapi.in').replace(/\/$/, '')}/stock`);
    nameUrl.searchParams.set('name', companyName);
    const reserved = await usageTracker.reserveRequest(this.providerId, { details: { endpoint: 'stock', symbol: symbol || null } });
    if (!reserved) throw new ProviderQuotaExceededError(this.providerId, this.nextReset(), 'IndianAPI daily cap reached.');

    let response: Response;
    try {
      response = await fetch(nameUrl, { headers: { 'X-API-Key': key, Accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
    } catch (error) {
      await usageTracker.lockProvider(this.providerId, this.nextReset(), 'IndianAPI quote request failed; no retries until next IST day.');
      throw error;
    }
    if (!response.ok) {
      await usageTracker.lockProvider(this.providerId, this.nextReset(), `IndianAPI quote HTTP ${response.status}; no retries until next IST day.`);
      throw new Error(`IndianAPI quote returned HTTP ${response.status}`);
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch (error) {
      await usageTracker.lockProvider(this.providerId, this.nextReset(), 'IndianAPI quote returned invalid JSON; no retries until next IST day.');
      throw error;
    }

    const row = body && typeof body === 'object' ? body as Row : {};
    const current = row.currentPrice && typeof row.currentPrice === 'object' ? row.currentPrice as Row : {};
    const price = number(current.NSE) ?? number(current.BSE);
    if (!price) return null;

    // This endpoint searches by name. Reject weak or unrelated matches rather
    // than risk putting another issuer's market price on an IPO card.
    const responseName = text(row.companyName);
    const responseSymbol = text(row.tickerId);
    const normalizeSymbol = (value: string) => value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    const symbolMatch = Boolean(symbol && responseSymbol && normalizeSymbol(symbol) === normalizeSymbol(responseSymbol));
    const ipoName = normalizeCompanyIdentity(companyName);
    const resultName = normalizeCompanyIdentity(responseName);
    const nameMatch = ipoName.length >= 6 && resultName.length >= 6 && (ipoName === resultName || ipoName.includes(resultName) || resultName.includes(ipoName));
    if (!symbolMatch && !nameMatch) return null;

    const changePercent = row.percentChange != null && Number.isFinite(Number(row.percentChange)) ? Number(row.percentChange) : undefined;
    return {
      source: 'IndianAPI',
      ltp: price,
      listingPrice: number(row.listingPrice ?? row.listing_price ?? row.openingPrice ?? row.opening_price ?? row.open) ?? undefined,
      changePercent,
      lastUpdated: new Date().toISOString(),
    };
  }

  private nextReset(): Date {
    const [year, month, day] = usageTracker.getTodayDateStr().split('-').map(Number);
    return new Date(Date.UTC(year, month - 1, day + 1, -5, -30));
  }

  private normalize(row: Row, bucket: string): NormalizedIpoPayload | null {
    const companyName = text(row.name) || text(row.company_name) || text(row.companyName);
    if (!companyName) return null;
    const symbol = text(row.symbol) || text(row.ticker);
    const isin = text(row.isin);
    const slug = (symbol || companyName).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
    const statusValue = (text(row.status) || bucket).toLowerCase();
    const status: NormalizedIpoPayload['status'] = statusValue.includes('list') ? 'LISTED' : statusValue.includes('clos') ? 'CLOSED' : statusValue.includes('open') ? 'OPEN' : 'UPCOMING';
    const category = row.is_sme === true || row.is_sme === 'true' || row.is_sme === 1 || String(row.issue_type || row.issueType || '').toLowerCase().includes('sme') ? 'SME' : 'MAINBOARD';
    const documentUrl = text(row.document_url) || text(row.documentUrl);
    const issueSizeCrores = nonNegativeNumber(row.issue_size_cr ?? row.issueSizeCrores ?? row.issue_size ?? row.issueSize);
    const rawListingGain = row.listing_gains ?? row.listing_gain_pct ?? row.listingGainPct;
    const listingGainPct = rawListingGain == null || rawListingGain === '' ? null : Number(String(rawListingGain).replace(/[% ,]/g, ''));
    const events = Array.isArray(row.schedule) ? row.schedule as Array<{ event?: unknown; date?: unknown }> : [];
    const eventDate = (kind: string) => {
      const match = events.find((event) => String(event.event || '').toLowerCase().includes(kind));
      return date(match?.date);
    };
    const timeline = row.timeline && typeof row.timeline === 'object' ? row.timeline as Row : {};
    return {
      companyName, symbol, isin, slug, status, category,
      listingGainPct: Number.isFinite(listingGainPct) ? listingGainPct : null,
      priceBandMin: number(row.min_price ?? row.minimumPrice),
      priceBandMax: number(row.max_price ?? row.maximumPrice),
      issuePrice: number(row.issue_price ?? row.issuePrice),
      lotSize: number(row.lot_size ?? row.lotSize),
      issueSizeCrores,
      freshIssueCrores: nonNegativeNumber(row.fresh_issue_cr ?? row.fresh_issue ?? row.freshIssueCrores),
      ofsCrores: nonNegativeNumber(row.ofs_cr ?? row.offer_for_sale_cr ?? row.ofs ?? row.ofsCrores),
      faceValue: number(row.face_value ?? row.faceValue),
      listingExchange: text(row.listing_exchange) || text(row.listingExchange) || text(row.exchange),
      registrar: text(row.registrar_name) || text(row.registrar) || text(asRecord(row.registrar_info)?.name),
      registrarUrl: text(row.registrar_url) || text(asRecord(row.registrar_info)?.website),
      officialWebsite: text(row.official_website) || text(row.company_website) || text(row.website),
      logoUrl: text(row.logo_url) || text(row.logoUrl) || text(row.logo),
      drhpUrl: documentUrl && /drhp/i.test(documentUrl) ? documentUrl : null,
      rhpUrl: documentUrl && /rhp/i.test(documentUrl) && !/drhp/i.test(documentUrl) ? documentUrl : null,
      dates: {
        offerStartDate: date(row.bidding_start_date ?? row.biddingStartDate),
        offerEndDate: date(row.bidding_end_date ?? row.biddingEndDate),
        allotmentDate: date(row.allotment_date ?? row.allotmentDate ?? timeline.allotment_date) || eventDate('allotment'),
        unblockingDate: date(row.refund_date ?? row.unblocking_date ?? row.unblockingDate ?? timeline.refund_initiation_date) || eventDate('refund'),
        creditToDematDate: date(row.credit_to_demat_date ?? row.creditToDematDate ?? timeline.credit_to_demat_date) || eventDate('credit'),
        listingDate: date(row.listing_date ?? row.listingDate ?? timeline.listing_date) || eventDate('listing'),
      },
    };
  }

  async fetchGmpData(): Promise<NormalizedGmpPayload[]> { return []; }
  async fetchSubscriptionData(): Promise<NormalizedSubscriptionPayload[]> { return []; }
}
