export type OfferLifecycleStatus = 'UPCOMING' | 'OPEN' | 'CLOSED' | 'LISTED';

export function getISTTimeString(value: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(value);
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? '00';
  return `${part('hour')}:${part('minute')}`;
}

function dateOnly(value: string | Date | null | undefined): string | undefined {
  if (!value) return undefined;
  const raw = value instanceof Date ? value.toISOString() : String(value);
  // Date-only values already represent the local calendar day. Timestamps in
  // Neon are stored at midnight IST (18:30Z on the previous UTC day), so taking
  // their ISO prefix shifts close dates back one day and wrongly excludes bids.
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;

  const instant = new Date(raw);
  if (Number.isNaN(instant.getTime())) return raw.slice(0, 10);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(instant);
  const part = (type: string) => parts.find((value) => value.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

/**
 * Database lifecycle status can lag the date-derived UI status on the close
 * date. Keep subscription ingestion aligned with the 17:30 IST close cutoff.
 */
export function isSubscriptionOfferOpen(
  status: OfferLifecycleStatus,
  offerStartDate: string | Date | null | undefined,
  offerEndDate: string | Date | null | undefined,
  asOfDate: string,
  asOfTime = '00:00',
): boolean {
  if (status !== 'OPEN' && status !== 'CLOSED') return false;
  const start = dateOnly(offerStartDate);
  const end = dateOnly(offerEndDate);
  if (end === asOfDate && asOfTime >= '17:30') return false;
  const insideKnownWindow = (!start || start <= asOfDate) && (!end || end >= asOfDate);
  if (!insideKnownWindow) return false;
  return status === 'OPEN' || Boolean(start && end);
}
