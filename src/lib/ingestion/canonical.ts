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
  // Several seed/provider rows used values such as TEMPORAVEL or ZEPTEMP as
  // if they were exchange tickers. Those are placeholders, not canonical
  // identifiers; publishing them caused speculative IPO cards and needless
  // AI research runs. Require the symbol to be a real-looking non-placeholder
  // value unless the row has a valid ISIN.
  const hasSymbol = symbol.length >= 2 &&
    !['UNKNOWN', 'TBD', 'N/A', 'NA'].includes(symbol) &&
    !symbol.includes('TEMP');
  return (hasIsin || hasSymbol) && (value.category === 'MAINBOARD' || value.category === 'SME');
}

export function isOfficialExchangeUrl(value?: string | null) {
  return Boolean(value && /(?:^|\.)((?:nseindia\.(?:com|in))|(?:bseindia\.(?:com|in))|sebi\.gov\.in)(?::\d+)?(?:\/|$)/i.test(value.replace(/^https?:\/\//i, '').toLowerCase()));
}

function normalizedHost(value?: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value.startsWith('http') ? value : `https://${value}`);
    return url.hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
}

export function isOfficialDocumentPayload(item: Pick<NormalizedIpoPayload, 'drhpUrl' | 'rhpUrl' | 'officialWebsite'>) {
  if (isOfficialExchangeUrl(item.rhpUrl) || isOfficialExchangeUrl(item.drhpUrl)) return true;

  // Issuer-hosted prospectuses are official too. Accept only a document URL
  // whose host exactly matches the explicit company website in the same IPO
  // payload (or is a subdomain of it); do not trust guessed third-party hosts.
  const websiteHost = normalizedHost(item.officialWebsite);
  if (!websiteHost) return false;
  return [item.rhpUrl, item.drhpUrl].some((documentUrl) => {
    const documentHost = normalizedHost(documentUrl);
    return Boolean(documentHost && (documentHost === websiteHost || documentHost.endsWith(`.${websiteHost}`)));
  });
}

export function stageFingerprint(item: Pick<NormalizedIpoPayload, 'companyName' | 'symbol' | 'isin' | 'slug'>) {
  return [item.isin || '', item.symbol || '', item.companyName, item.slug].join('|').toLowerCase().replace(/\s+/g, ' ').trim();
}
