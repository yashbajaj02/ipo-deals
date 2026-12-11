import type { NormalizedIpoPayload } from './types';

export const DOCUMENT_FIELDS = [
  'faceValue', 'freshIssueCrores', 'ofsCrores', 'listingExchange', 'registrar',
] as const;

export type DocumentField = typeof DOCUMENT_FIELDS[number];
export type FieldProvenance = { provider: string; source: string; official: boolean; fetchedAt: string };
export type IpoSourceMetadata = { fields?: Partial<Record<DocumentField, FieldProvenance>> };

/** Stable identity used to reconcile provider spelling/punctuation differences. */
export function normalizeCompanyIdentity(value: string | null | undefined): string {
  return String(value ?? '')
    .toLowerCase()
    .replace(/\b(limited|ltd|private|india)\b/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((token) => token.length > 4 && token.endsWith('s') ? token.slice(0, -1) : token)
    .join('');
}

export function isCanonicalIpo(value: Pick<NormalizedIpoPayload, 'isin' | 'symbol' | 'category'> | { isin?: string | null; symbol?: string | null; category?: string | null }) {
  const isin = String(value.isin ?? '').trim();
  const symbol = String(value.symbol ?? '').trim().toUpperCase();
  const hasIsin = /^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(isin);
  const hasSymbol = symbol.length >= 2 && !['UNKNOWN', 'TBD', 'N/A', 'NA'].includes(symbol);
  return (hasIsin || hasSymbol) && (value.category === 'MAINBOARD' || value.category === 'SME');
}

export function isOfficialExchangeUrl(value?: string | null) {
  return Boolean(value && /(?:^|\.)((?:nseindia\.(?:com|in))|(?:bseindia\.(?:com|in))|sebi\.gov\.in)(?::\d+)?(?:\/|$)/i.test(value.replace(/^https?:\/\//i, '').toLowerCase()));
}

export function isOfficialDocumentPayload(item: Pick<NormalizedIpoPayload, 'drhpUrl' | 'rhpUrl'>) {
  return isOfficialExchangeUrl(item.rhpUrl) || isOfficialExchangeUrl(item.drhpUrl);
}

export function stageFingerprint(item: Pick<NormalizedIpoPayload, 'companyName' | 'symbol' | 'isin' | 'slug'>) {
  return [item.isin || '', item.symbol || '', item.companyName, item.slug].join('|').toLowerCase().replace(/\s+/g, ' ').trim();
}
