import { BaseIpoProviderAdapter } from './base';
import { NormalizedIpoPayload, NormalizedGmpPayload, NormalizedSubscriptionPayload, ProviderQuotaExceededError, ProviderUnavailableError } from '../types';
import { usageTracker } from '../usage-tracker';

/** Mainboard/basic catalog provider. Rich fields remain owned by other providers. */
export class IpoGmp247ProviderAdapter extends BaseIpoProviderAdapter {
  readonly providerId = 'ipogmp247';
  readonly providerName = 'IPOGMP247 Mainboard Basic Feed';
  readonly priorityRank = 2;

  private getApiKey() { return process.env.IPO_GMP_247 || process.env.IPOGMP247_API_KEY; }
  isConfigured() { return Boolean(this.getApiKey()?.trim()); }

  async fetchIpos(): Promise<NormalizedIpoPayload[]> {
    const apiKey = this.getApiKey();
    if (!apiKey) throw new ProviderUnavailableError(this.providerId, 'IPOGMP247 key is not configured.');
    if (!await usageTracker.reserveRequest(this.providerId, { details: { endpoint: 'ipos', role: 'backup_catalog' } })) {
      const [year, month, day] = usageTracker.getTodayDateStr().split('-').map(Number);
      throw new ProviderQuotaExceededError(this.providerId, new Date(Date.UTC(year, month - 1, day + 1, -5, -30)), 'IPOGMP247 daily quota or pacing gate is active.', 429);
    }
    let response: Response;
    try {
      response = await fetch(process.env.IPOGMP247_API_URL || 'https://ipogmp247.in/api/extension-save/v1/ipos', {
        headers: { 'x-api-key': apiKey, Accept: 'application/json' }, signal: AbortSignal.timeout(15000),
      });
    } catch (error) {
      const [year, month, day] = usageTracker.getTodayDateStr().split('-').map(Number);
      await usageTracker.lockProvider(this.providerId, new Date(Date.UTC(year, month - 1, day + 1, -5, -30)), 'IPOGMP247 request failed; no same-day retry.');
      throw error;
    }
    if (response.status === 429 || response.status === 402) {
      const [year, month, day] = usageTracker.getTodayDateStr().split('-').map(Number);
      const resetAt = new Date(Date.UTC(year, month - 1, day + 1, -5, -30));
      await usageTracker.lockProvider(this.providerId, resetAt, `IPOGMP247 rate limit (HTTP ${response.status})`);
      throw new ProviderQuotaExceededError(this.providerId, resetAt, 'IPOGMP247 rate limit reached', response.status);
    }
    if (!response.ok) {
      const [year, month, day] = usageTracker.getTodayDateStr().split('-').map(Number);
      await usageTracker.lockProvider(this.providerId, new Date(Date.UTC(year, month - 1, day + 1, -5, -30)), `IPOGMP247 HTTP ${response.status}; no same-day retry.`);
      throw new Error(`IPOGMP247 API returned HTTP ${response.status}`);
    }
    const body = await response.json() as { data?: Record<string, unknown>[]; ipos?: Record<string, unknown>[] };
    const rows = Array.isArray(body.data) ? body.data : Array.isArray(body.ipos) ? body.ipos : [];
    const today = new Date().toISOString().slice(0, 10);
    return rows.filter((row) => String(row.category || '').toUpperCase() === 'MAINBOARD').map((row) => {
      const companyName = String(row.ipo_name || row.name || row.company_name || '').trim();
      const symbol = row.symbol ? String(row.symbol).trim() : undefined;
      const slug = (symbol || companyName).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
      const band = String(row.price_band || '').match(/[\d,.]+/g)?.map((v) => Number(v.replace(/,/g, ''))) || [];
      const offerStartDate = this.date(row.ipo_open_date), offerEndDate = this.date(row.ipo_close_date), listingDate = this.date(row.ipo_listing_date);
      const status: NormalizedIpoPayload['status'] = listingDate && listingDate <= today ? 'LISTED' : offerEndDate && offerEndDate < today ? 'CLOSED' : offerStartDate && offerStartDate <= today ? 'OPEN' : 'UPCOMING';
      const lotSize = Number(row.lot_size);
      return { companyName, symbol, slug, category: 'MAINBOARD' as const, status, priceBandMin: band[0] || null, priceBandMax: band[1] || band[0] || null, lotSize: Number.isFinite(lotSize) && lotSize > 0 ? lotSize : null, dates: { offerStartDate, offerEndDate, listingDate } };
    }).filter((row) => row.companyName && row.slug);
  }
  private date(value: unknown): string | null { if (!value) return null; const parsed = new Date(String(value)); return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString().slice(0, 10); }
  async fetchGmpData(): Promise<NormalizedGmpPayload[]> { return []; }
  async fetchSubscriptionData(): Promise<NormalizedSubscriptionPayload[]> { return []; }
}
