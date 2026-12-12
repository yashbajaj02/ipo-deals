import { readIpoMatchSignals } from './ipo-matcher.ts';
import type { NormalizedSubscriptionPayload } from './types';

function readNumber(...values: unknown[]): number | undefined {
  for (const value of values) {
    if (value == null || (typeof value === 'string' && !value.trim())) continue;
    const normalized = typeof value === 'string'
      ? value.replace(/,/g, '').replace(/\s*x$/i, '').trim()
      : value;
    if (typeof normalized === 'string' && /^(?:-|–|—|n\/a|na|unavailable|null)$/i.test(normalized)) continue;
    const parsed = Number(normalized);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return undefined;
}

function objectValue(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function toSlug(item: Record<string, unknown>): string {
  const name = String(item.name || item.company || item.company_name || item.display_name || '');
  return String(item.slug || name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, ''));
}

/**
 * Normalize IPO Alerts' documented `subscription` object. Its free response
 * exposes the overall multiple and bid/offered share counts; category fields
 * are preserved only if the provider actually returns them.
 */
export function normalizeIpoAlertsSubscription(
  item: Record<string, unknown>,
  providerId = 'ipo_alerts',
): NormalizedSubscriptionPayload | null {
  const subscription = objectValue(item.subscription ?? item.subscriptionData ?? item.subscription_data);
  const categories = objectValue(subscription.categories ?? subscription.categoryBreakdown ?? subscription.category_breakdown ?? item.categories);
  const qibSubscription = readNumber(categories.qib, categories.QIB, subscription.qib, subscription.qibSubscription, subscription.qib_subscription, item.qib, item.qibSubscription, item.qib_subscription);
  const niiSubscription = readNumber(categories.nii, categories.NII, subscription.nii, subscription.niiSubscription, subscription.nii_subscription, item.nii, item.niiSubscription, item.nii_subscription);
  const retailSubscription = readNumber(categories.retail, categories.Retail, subscription.retail, subscription.retailSubscription, subscription.retail_subscription, item.retail, item.retailSubscription, item.retail_subscription);
  const sharesOffered = readNumber(
    subscription.noOfSharesOffered,
    subscription.no_of_shares_offered,
    subscription.shares_offered,
    subscription.sharesOffered,
    item.noOfSharesOffered,
  );
  const sharesBid = readNumber(
    subscription.noOfsharesBid,
    subscription.noOfSharesBid,
    subscription.no_of_shares_bid,
    subscription.shares_bid,
    subscription.sharesBid,
    item.noOfsharesBid,
    item.noOfSharesBid,
  );
  const totalSubscription = readNumber(
    subscription.timesSubscribed,
    subscription.times_subscribed,
    subscription.total,
    subscription.overall,
    subscription.totalSubscription,
    subscription.total_subscription,
    subscription.overallSubscription,
    subscription.overall_subscription,
    item.timesSubscribed,
    item.times_subscribed,
  ) ?? (sharesBid != null && sharesOffered != null && sharesOffered > 0
    ? sharesBid / sharesOffered
    : undefined);

  const companyName = String(item.name || item.company || item.company_name || item.display_name || '').trim();
  const companySlug = toSlug(item);
  if (!companySlug || totalSubscription === undefined) return null;

  const timestampValue = subscription.updatedAt ?? subscription.updated_at ?? item.updatedAt;
  const parsedTimestamp = timestampValue ? new Date(String(timestampValue)) : new Date();
  const snapshotTimestamp = Number.isNaN(parsedTimestamp.getTime()) ? new Date() : parsedTimestamp;

  return {
    // Subscription feeds sometimes use a consumer-facing name while the
    // canonical catalog uses the issuer's legal name. Carry the same stable
    // identifiers and unique price/schedule fingerprint used by the GMP
    // matcher so those rows can still be linked safely.
    ...readIpoMatchSignals(item),
    companySlug,
    companyName: companyName || undefined,
    symbol: String(item.symbol || item.ticker || '').trim() || undefined,
    isin: String(item.isin || '').trim() || undefined,
    totalSubscription,
    qibSubscription,
    niiSubscription,
    bNiiSubscription: readNumber(categories.bnii, categories.BNII, subscription.bnii, subscription.bniiSubscription),
    sNiiSubscription: readNumber(categories.snii, categories.SNII, subscription.snii, subscription.sniiSubscription),
    retailSubscription,
    employeeSubscription: readNumber(categories.employee, subscription.employee, subscription.employeeSubscription),
    shareholderSubscription: readNumber(categories.shareholder, subscription.shareholder, subscription.shareholderSubscription),
    sharesOffered: sharesOffered == null ? undefined : Math.trunc(sharesOffered),
    sharesBid: sharesBid == null ? undefined : Math.trunc(sharesBid),
    snapshotTimestamp,
    providerId,
  };
}
