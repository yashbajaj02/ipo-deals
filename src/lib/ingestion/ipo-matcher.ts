import { normalizeCompanyIdentity } from './canonical.ts';

export interface IpoMatchSignals {
  slug?: string | null;
  companySlug?: string | null;
  companyName?: string | null;
  isin?: string | null;
  symbol?: string | null;
  category?: string | null;
  priceBandMax?: string | number | null;
  lotSize?: string | number | null;
  issueSizeCrores?: string | number | null;
  offerStartDate?: string | null;
  offerEndDate?: string | null;
}

const key = (value?: string | null) => value?.trim().toUpperCase() || '';
const equalKey = (a?: string | null, b?: string | null) => Boolean(key(a) && key(a) === key(b));
const conflicts = (a?: string | null, b?: string | null) => Boolean(key(a) && key(b) && !equalKey(a, b));

function day(value?: string | null) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value ?? '') ? Date.parse(value!) / 86_400_000 : NaN;
}

function near(a: unknown, b: unknown, tolerance: number) {
  const left = Number(a);
  const right = Number(b);
  return Number.isFinite(left) && Number.isFinite(right) && left > 0 && right > 0 &&
    Math.abs(left - right) <= right * tolerance + Number.EPSILON;
}

export function matchesIpoFingerprint(incoming: IpoMatchSignals, candidate: IpoMatchSignals) {
  const sameBoard = ['MAINBOARD', 'SME'].includes(incoming.category ?? '') && incoming.category === candidate.category;
  return near(incoming.priceBandMax, candidate.priceBandMax, 0) &&
    (Math.abs(day(incoming.offerStartDate) - day(candidate.offerStartDate)) <= 1 ||
     Math.abs(day(incoming.offerEndDate) - day(candidate.offerEndDate)) <= 1) &&
    (sameBoard || near(incoming.lotSize, candidate.lotSize, 0.02) || near(incoming.issueSizeCrores, candidate.issueSizeCrores, 0.02));
}

/** Strong identifiers take priority. Ambiguities and identifier conflicts never merge. */
export function resolveIpoMatch<T extends IpoMatchSignals>(incoming: IpoMatchSignals, catalog: T[], requireNameSchedule = false) {
  const compatible = (row: T) => !conflicts(incoming.isin, row.isin) && !conflicts(incoming.symbol, row.symbol);
  const stable = catalog.filter((row) =>
    equalKey(incoming.isin, row.isin) || equalKey(incoming.symbol, row.symbol) ||
    equalKey(incoming.slug ?? incoming.companySlug, row.slug));
  if (stable.length) return { match: stable.length === 1 && compatible(stable[0]) ? stable[0] : undefined, ambiguous: stable.length !== 1 || !compatible(stable[0]) };

  const name = normalizeCompanyIdentity(incoming.companyName);
  const byName = catalog.filter((row) => name.length >= 5 && name === normalizeCompanyIdentity(row.companyName) &&
    (!requireNameSchedule || (day(incoming.offerStartDate) <= day(row.offerEndDate) && day(row.offerStartDate) <= day(incoming.offerEndDate))));
  if (byName.length === 1) return { match: compatible(byName[0]) ? byName[0] : undefined, ambiguous: !compatible(byName[0]) };
  const fingerprints = (byName.length ? byName : catalog).filter((row) => matchesIpoFingerprint(incoming, row));
  if (fingerprints.length === 1 && compatible(fingerprints[0])) return { match: fingerprints[0], ambiguous: false };
  return { match: undefined, ambiguous: byName.length > 1 || fingerprints.length > 0 };
}

export function readIpoMatchSignals(row: Record<string, unknown>): IpoMatchSignals {
  const dates = (row.timeline ?? row.dates ?? {}) as Record<string, unknown>;
  const price = (row.price_band ?? row.priceBand ?? {}) as Record<string, unknown>;
  const label = String(row.category ?? row.board ?? row.ipo_type ?? row.type ?? '').toUpperCase().replace(/[^A-Z]/g, '');
  const date = (value: unknown) => {
    if (typeof value !== 'string') return undefined;
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
    const timestamp = Date.parse(value);
    return Number.isFinite(timestamp) && /\b20\d{2}\b|^20\d{2}-/.test(value)
      ? new Date(timestamp + 330 * 60_000).toISOString().slice(0, 10)
      : undefined;
  };
  const numeric = (value: unknown) => {
    const parsed = Number(String(value ?? '').replace(/[₹,]/g, '').replace(/\s*x$/i, '').trim());
    return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
  };
  const rangeValue = row.priceRange ?? row.price_range ?? row.price_band;
  const range = typeof rangeValue === 'string'
    ? rangeValue.split(/[-–—]/).at(-1) : undefined;
  const schedule = Array.isArray(row.schedule) ? row.schedule as Array<{ event?: string; date?: unknown }> : [];
  return {
    category: label.includes('SME') ? 'SME' : label.includes('MAIN') ? 'MAINBOARD' : undefined,
    priceBandMax: numeric(row.price_max ?? row.max_price ?? row.priceBandMax ?? row.maxPrice ?? row.upperPrice ?? row.upper_price ?? price.max ?? price.upper ?? range),
    offerStartDate: date(row.open_date ?? row.openDate ?? row.startDate ?? row.start_date ?? row.offerStartDate ?? dates.open_date ?? dates.openDate ?? dates.offerStartDate ?? schedule.find((entry) => /open/i.test(entry.event ?? ''))?.date),
    offerEndDate: date(row.close_date ?? row.closeDate ?? row.endDate ?? row.end_date ?? row.offerEndDate ?? dates.close_date ?? dates.closeDate ?? dates.offerEndDate ?? schedule.find((entry) => /clos/i.test(entry.event ?? ''))?.date),
    lotSize: numeric(row.lot_size ?? row.lotSize ?? row.minQty ?? row.lot),
    issueSizeCrores: numeric(row.issue_size_crores ?? row.issueSizeCrores ?? row.issue_size_cr),
  };
}
