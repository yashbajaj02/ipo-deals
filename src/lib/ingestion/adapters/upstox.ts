import { BaseIpoProviderAdapter } from './base';
import { NormalizedIpoPayload, NormalizedGmpPayload, NormalizedSubscriptionPayload, ProviderUnavailableError, ProviderQuotaExceededError } from '../types';
import { usageTracker } from '../usage-tracker';
import { getActiveUpstoxToken } from '@/lib/services/upstox-token';

// Upstox returns heterogeneous JSON objects across list/detail endpoints.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type UpstoxRow = Record<string, any>;

/** Upstox is the lifecycle/detail source; it never supplies unofficial GMP. */
export class UpstoxIpoProviderAdapter extends BaseIpoProviderAdapter {
  readonly providerId = 'upstox';
  readonly providerName = 'Upstox IPO Lifecycle & Details';
  readonly priorityRank = 1;
  private details = new Map<string, UpstoxRow>();

  private token() { return getActiveUpstoxToken(); }
  isConfigured() { return process.env.ENABLE_UPSTOX === 'true' && Boolean(this.token()); }

  private async request(url: string): Promise<UpstoxRow> {
    if (!this.token()) throw new ProviderUnavailableError(this.providerId, 'UPSTOX_ACCESS_TOKEN is not configured.');
    if (!usageTracker.hasQuota(this.providerId)) throw new ProviderQuotaExceededError(this.providerId, new Date(Date.now() + 86400000), 'Upstox request quota exhausted');
    await usageTracker.recordRequest(this.providerId);
    const response = await fetch(url, { headers: { Accept: 'application/json', Authorization: `Bearer ${this.token()}` }, signal: AbortSignal.timeout(20000) });
    if (response.status === 401 || response.status === 403) throw new ProviderUnavailableError(this.providerId, 'Upstox access token is expired or unauthorized.');
    if (response.status === 429) throw new ProviderQuotaExceededError(this.providerId, new Date(Date.now() + 60000), 'Upstox rate limit reached', 429);
    if (!response.ok) throw new Error(`Upstox API returned HTTP ${response.status}`);
    return await response.json() as UpstoxRow;
  }

  async fetchIpos(): Promise<NormalizedIpoPayload[]> {
    if (!this.isConfigured()) throw new ProviderUnavailableError(this.providerId, 'Enable Upstox and configure UPSTOX_ACCESS_TOKEN.');
    const rows = new Map<string, UpstoxRow>();
    for (const status of ['upcoming', 'open', 'closed', 'listed']) for (const issueType of ['regular', 'sme']) {
      const body = await this.request(`https://api.upstox.com/v2/ipos?status=${status}&issue_type=${issueType}&page_number=1&records=30`);
      for (const row of Array.isArray(body.data) ? body.data : []) rows.set(String(row.id || row.slug || row.symbol || row.name), row);
    }
    const unique = [...rows.values()];
    const detailed = await this.withConcurrency(unique, 5, (row) => this.request(`https://api.upstox.com/v2/ipos/${encodeURIComponent(String(row.id))}`).then((body) => body.data || row).catch(() => row));
    return detailed.map((row) => { this.details.set(String(row.id || row.slug), row); return this.normalize(row); }).filter((row) => row.companyName && row.slug);
  }

  private normalize(row: UpstoxRow): NormalizedIpoPayload {
    const timeline = row.timeline || {};
    const rawStatus = String(row.status || '').toUpperCase();
    const category = String(row.issue_type || '').toLowerCase() === 'sme' ? 'SME' : 'MAINBOARD';
    const companyName = String(row.name || row.company_name || '').trim();
    const slug = String(row.id || row.slug || companyName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, ''));
    const status: NormalizedIpoPayload['status'] = ['UPCOMING', 'OPEN', 'CLOSED', 'LISTED'].includes(rawStatus) ? rawStatus as NormalizedIpoPayload['status'] : 'UPCOMING';
    return {
      companyName, symbol: row.symbol ? String(row.symbol) : undefined, isin: row.isin ? String(row.isin) : undefined, slug, category, status,
      priceBandMin: Number(row.minimum_price) > 0 ? Number(row.minimum_price) : null, priceBandMax: Number(row.maximum_price) > 0 ? Number(row.maximum_price) : null,
      lotSize: Number(row.lot_size) > 0 ? Number(row.lot_size) : null, issueSizeCrores: Number(row.issue_size) > 0 ? Number(row.issue_size) : null,
      faceValue: Number(row.face_value) > 0 ? Number(row.face_value) : null, listingPrice: Number(row.listing_price) > 0 ? Number(row.listing_price) : null,
      drhpUrl: row.drhp_url ? String(row.drhp_url) : null, rhpUrl: row.rhp_url ? String(row.rhp_url) : null, listingExchange: row.listing_exchange ? String(row.listing_exchange) : null,
      registrar: row.registrar_info?.name ? String(row.registrar_info.name) : null, registrarUrl: row.registrar_info?.website ? String(row.registrar_info.website) : null,
      dates: { offerStartDate: timeline.application_start_date || row.bidding_start_date || null, offerEndDate: timeline.application_end_date || row.bidding_end_date || null, allotmentDate: timeline.allotment_date || null, unblockingDate: timeline.refund_initiation_date || null, listingDate: timeline.listing_date || null },
    };
  }

  private async withConcurrency<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
    const out: R[] = []; let cursor = 0;
    const worker = async () => { while (cursor < items.length) { const i = cursor++; out[i] = await fn(items[i]); } };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker)); return out;
  }

  async fetchGmpData(): Promise<NormalizedGmpPayload[]> { return []; }
  async fetchSubscriptionData(): Promise<NormalizedSubscriptionPayload[]> {
    return [...this.details.entries()].flatMap(([id, row]) => { const total = Number(row.total_subscription); if (!Number.isFinite(total) || total < 0) return []; return [{ companySlug: String(row.id || id), totalSubscription: total, snapshotTimestamp: new Date(), providerId: this.providerId }]; });
  }
}
