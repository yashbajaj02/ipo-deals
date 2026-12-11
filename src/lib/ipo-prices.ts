import type { IpoItem } from '@/types/ipo';

export function returnFromIssuePrice(price?: number, issuePrice?: number): number | undefined {
  if (price == null || !Number.isFinite(price) || price <= 0 ||
      issuePrice == null || !Number.isFinite(issuePrice) || issuePrice <= 0) return;
  return (price / issuePrice - 1) * 100;
}

export function formatPriceReturn(price?: number, issuePrice?: number) {
  const percent = returnFromIssuePrice(price, issuePrice);
  const text = price != null && Number.isFinite(price) && price > 0
    ? `₹${price.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`
    : '—';
  if (percent == null) return { text, tone: '' };
  const rounded = Number(percent.toFixed(1));
  return {
    text: `${text} (${rounded > 0 ? '+' : ''}${rounded}%)`,
    tone: rounded > 0 ? 'text-emerald-600 dark:text-emerald-400'
      : rounded < 0 ? 'text-rose-600 dark:text-rose-400' : '',
  };
}

export function lastPreListingGmp(ipo: IpoItem) {
  const finalAmount = ipo.listing?.finalGmp;
  const amount = finalAmount ?? ipo.lastPreListingRumor ?? ipo.gmp?.amount;
  const issuePrice = ipo.listing?.issuePrice ?? ipo.issuePrice ?? ipo.priceBandMax;
  const percentage = finalAmount != null && issuePrice && issuePrice > 0
    ? finalAmount / issuePrice * 100
    : amount === ipo.gmp?.amount ? ipo.gmp?.percentage : issuePrice && issuePrice > 0 && amount != null ? amount / issuePrice * 100 : undefined;
  return { amount, percentage };
}

// The IPO special pre-open price-discovery session starts at 09:00 IST.
export function isBeforeListing(timestamp: Date, listingDate?: string): boolean {
  return !listingDate || timestamp.getTime() < new Date(`${listingDate}T09:00:00+05:30`).getTime();
}
