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
  const historyIsNewer = Boolean(ipo.gmp?.sourceTimestamp && ipo.lastPreListingRumorAt &&
    Date.parse(ipo.gmp.sourceTimestamp) > Date.parse(ipo.lastPreListingRumorAt));
  const frozenAmount = historyIsNewer ? undefined :
    ipo.lastPreListingRumor ?? (ipo.gmp ? undefined : ipo.listing?.finalGmp);
  const amount = frozenAmount ?? ipo.gmp?.amount;
  const price = ipo.priceBandMax ?? ipo.listing?.issuePrice ?? ipo.issuePrice;
  const percentage = frozenAmount == null ? ipo.gmp?.percentage :
    price && price > 0 ? frozenAmount / price * 100 : undefined;
  return { amount, percentage };
}

export function formatLastPreListingGmp(ipo: IpoItem) {
  const { amount, percentage } = lastPreListingGmp(ipo);
  if (amount == null) return '—';
  return `₹${amount}${percentage == null ? '' : ` (${percentage > 0 ? '+' : ''}${percentage.toFixed(1)}%)`}`;
}

export function formatOverallSubscription(ipo: IpoItem) {
  const total = ipo.subscription?.total;
  if (total != null && Number.isFinite(total) && total >= 0) return `${total}x`;
  if (ipo.status === 'UPCOMING') return 'Not open';
  if (ipo.status === 'OPEN') return 'Awaiting feed';
  return 'Not reported';
}

export function hasListingStarted(listingDate: string | undefined, today: string, time: string): boolean {
  return Boolean(listingDate && (listingDate < today || (listingDate === today && time >= '10:00')));
}

export function isBeforeListing(timestamp: Date, listingDate?: string): boolean {
  return !listingDate || timestamp.getTime() < new Date(`${listingDate}T10:00:00+05:30`).getTime();
}

/** Listing quote dispatch is allowed from 10:05 through the 10:15 IST minute. */
export function isListingCaptureWindow(timestamp: Date): boolean {
  const ist = new Date(timestamp.getTime() + 330 * 60_000);
  const day = ist.getUTCDay();
  const minute = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  return day >= 1 && day <= 5 && minute >= 605 && minute <= 615;
}
