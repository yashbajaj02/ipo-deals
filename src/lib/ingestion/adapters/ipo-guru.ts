import { BaseIpoProviderAdapter } from './base';
import {
  NormalizedGmpPayload,
  NormalizedIpoPayload,
  NormalizedSubscriptionPayload,
  ProviderQuotaExceededError,
} from '../types';
import { usageTracker } from '../usage-tracker';

/** IPO Guru is deliberately scoped to its bulk, free-tier /gmp endpoint only. */
export class IpoGuruProviderAdapter extends BaseIpoProviderAdapter {
  readonly providerId = 'ipo_guru';
  readonly providerName = 'IPO Guru';
  readonly priorityRank = 1;

  private getApiKey(): string | undefined {
    return process.env.IPO_GURU_KEY || process.env.IPO_GURU_API_KEY;
  }

  private getApiRoot(): string {
    const configured = process.env.IPO_GURU_API_URL || 'https://www.ipoguru.in/api/v2/ipos';
    return configured.replace(/\/ipos\/?$/, '');
  }

  isConfigured(): boolean {
    return Boolean(this.getApiKey()?.trim());
  }

  async fetchIpos(): Promise<NormalizedIpoPayload[]> {
    return [];
  }

  async fetchSubscriptionData(): Promise<NormalizedSubscriptionPayload[]> {
    return [];
  }

  async fetchGmpData(companySlug?: string): Promise<NormalizedGmpPayload[]> {
    const apiKey = this.getApiKey();
    if (!apiKey) return [];

    const reserved = await usageTracker.reserveRequest(this.providerId, { details: { endpoint: 'gmp' } });
    if (!reserved) {
      const [year, month, day] = usageTracker.getTodayDateStr().split('-').map(Number);
      const resetAt = new Date(Date.UTC(year, month - 1, day + 1, -5, -30));
      throw new ProviderQuotaExceededError(this.providerId, resetAt, 'IPO Guru quota or pacing gate is active.', 429);
    }

    let response: Response;
    try {
      response = await fetch(`${this.getApiRoot()}/gmp`, {
        method: 'GET',
        headers: { 'X-API-KEY': apiKey, Accept: 'application/json' },
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      const [year, month, day] = usageTracker.getTodayDateStr().split('-').map(Number);
      const resetAt = new Date(Date.UTC(year, month - 1, day + 1, -5, -30));
      await usageTracker.lockProvider(this.providerId, resetAt, 'IPO Guru GMP request failed; retry deferred until next scheduled slot.');
      throw error;
    }

    if (response.status === 429 || response.status === 402) {
      const [year, month, day] = usageTracker.getTodayDateStr().split('-').map(Number);
      const resetAt = new Date(Date.UTC(year, month - 1, day + 1, -5, -30));
      await usageTracker.lockProvider(this.providerId, resetAt, `IPO Guru GMP HTTP ${response.status}; no retry until the next IST quota day.`);
      throw new ProviderQuotaExceededError(this.providerId, resetAt, 'IPO Guru GMP quota was rejected.', response.status);
    }
    if (!response.ok) {
      const [year, month, day] = usageTracker.getTodayDateStr().split('-').map(Number);
      const resetAt = new Date(Date.UTC(year, month - 1, day + 1, -5, -30));
      await usageTracker.lockProvider(this.providerId, resetAt, `IPO Guru GMP HTTP ${response.status}; retry deferred until next IST quota day.`);
      throw new Error(`IPO Guru GMP endpoint returned HTTP ${response.status}`);
    }

    const body = await response.json() as Record<string, unknown> | Record<string, unknown>[];
    const rawList = Array.isArray(body)
      ? body
      : Array.isArray(body.data) ? body.data as Record<string, unknown>[]
      : Array.isArray(body.gmp) ? body.gmp as Record<string, unknown>[]
      : Array.isArray(body.ipos) ? body.ipos as Record<string, unknown>[]
      : [];

    const observedAt = new Date();
    return rawList.flatMap((item) => {
      if (item.is_listed === true || ['closed', 'listed'].includes(String(item.status || '').toLowerCase())) return [];
      const name = String(item.name || item.display_name || item.company_name || item.ipo_name || '').trim();
      const slug = String(item.slug || item.company_slug || item.ipo_slug || name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, ''));
      const nested = item.gmp && typeof item.gmp === 'object' ? item.gmp as Record<string, unknown> : null;
      const amountRaw = nested?.price ?? nested?.amount ?? item.gmp_amount ?? item.gmp;
      const amount = typeof amountRaw === 'number' ? amountRaw : typeof amountRaw === 'string' ? Number(amountRaw.replace(/[₹,]/g, '').trim()) : NaN;
      if (!slug || !Number.isFinite(amount)) return [];

      const maxPriceRaw = item.price_max ?? item.max_price ?? item.issue_price ?? item.price;
      const maxPrice = typeof maxPriceRaw === 'number' ? maxPriceRaw : Number(String(maxPriceRaw ?? '').replace(/[₹,]/g, ''));
      const reportedPct = nested?.percentage ?? item.gmp_percent ?? item.gmp_percentage;
      const parsedPct = typeof reportedPct === 'number' ? reportedPct : Number(String(reportedPct ?? '').replace(/[% ,]/g, ''));
      const sourceRaw = nested?.updated_at ?? nested?.updatedAt ?? item.gmp_updated_at ?? item.updated_at ?? item.updatedAt;
      const sourceTimestamp = sourceRaw ? new Date(String(sourceRaw)) : observedAt;
      if (!Number.isFinite(sourceTimestamp.getTime())) return [];
      if (companySlug && slug !== companySlug) return [];

      const percentage = Number.isFinite(parsedPct) ? parsedPct : maxPrice > 0 ? amount / maxPrice * 100 : 0;
      const estimateRaw = nested?.estimated_listing_price ?? item.estimated_listing_price;
      const estimate = typeof estimateRaw === 'number' ? estimateRaw : Number(String(estimateRaw ?? ''));
      return [{
        companySlug: slug,
        companyName: name || undefined,
        symbol: String(item.symbol || item.ticker || '').trim() || undefined,
        isin: String(item.isin || '').trim() || undefined,
        gmpAmount: amount,
        gmpPercentage: percentage,
        estimatedListingPrice: Number.isFinite(estimate) && estimate > 0 ? estimate : maxPrice > 0 ? maxPrice + amount : undefined,
        sourceTimestamp,
        providerId: this.providerId,
      }];
    });
  }
}
