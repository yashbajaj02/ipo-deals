import type { IpoItem } from '@/types/ipo';

export function gainFromUpperPriceBand(price?: number, maxPrice?: number): number | undefined {
  if (price == null || !Number.isFinite(price) || price <= 0 ||
      maxPrice == null || !Number.isFinite(maxPrice) || maxPrice <= 0) return;
  return ((price - maxPrice) / maxPrice) * 100;
}

export function formatPriceReturn(price?: number, maxPrice?: number) {
  const percent = gainFromUpperPriceBand(price, maxPrice);
  const text = price != null && Number.isFinite(price) && price > 0
    ? `₹${price.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    : '—';
  if (percent == null) return { text, tone: '' };
  const rounded = Number(percent.toFixed(2));
  return {
    text: `${text} (${rounded > 0 ? '+' : ''}${rounded.toFixed(2)}%)`,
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

/** Listing quote dispatch is allowed from 10:05 through the 10:15 IST minute. */
export function isListingCaptureWindow(timestamp: Date): boolean {
  const ist = new Date(timestamp.getTime() + 330 * 60_000);
  const day = ist.getUTCDay();
  const minute = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  return day >= 1 && day <= 5 && minute >= 605 && minute <= 615;
}
