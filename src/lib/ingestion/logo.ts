const ISIN_PATTERN = /^[A-Z]{2}[A-Z0-9]{9}[0-9]$/i;
const logoCache = new Map<string, string | null>();

async function fetchWithTimeout(url: string, init?: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 2500);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}

/** Resolve a real company mark without replacing an existing provider logo. */
export async function getIpoLogoUrl({
  isin,
  symbol,
  brandSlug,
  companyName,
  officialWebsite,
  fallbackUrl,
}: {
  isin?: string | null;
  symbol?: string | null;
  brandSlug?: string | null;
  companyName?: string | null;
  officialWebsite?: string | null;
  fallbackUrl?: string | null;
}): Promise<string | null> {
  const cacheKey = [isin, symbol, brandSlug, companyName]
    .map((value) => String(value ?? '').trim().toLowerCase())
    .join('|');
  if (cacheKey && logoCache.has(cacheKey)) return logoCache.get(cacheKey) ?? null;
  let resolved: string | null = null;
  if (isin && ISIN_PATTERN.test(isin)) {
    const base = `https://company-logo.shareperks.in/logo/${encodeURIComponent(isin.toUpperCase())}`;
    try {
      const metadata = await fetchWithTimeout(`${base}.json`);
      if (metadata.ok) {
        const icon = `${base}/icon.svg`;
        const iconResponse = await fetchWithTimeout(icon, { method: 'HEAD' });
        if (iconResponse.ok) resolved = icon;
      }
    } catch {
      // Continue to the next free source.
    }
  }

  if (resolved) {
    logoCache.set(cacheKey, resolved);
    return resolved;
  }

  if (symbol) {
    const key = symbol.trim().toUpperCase();
    const url = `https://api.dharun.dev/v1/logos/${encodeURIComponent(key.trim())}`;
    try {
      const apiKey = process.env.DHARUN_API_KEY?.trim();
      const response = await fetchWithTimeout(url, {
        method: 'GET',
        headers: apiKey ? { 'x-api-key': apiKey } : undefined,
      });
      if (response.ok) {
        resolved = url;
      }
    } catch {
      // Continue to the explicit official website.
    }
  }

  if (!resolved && officialWebsite) {
    try {
      const domain = new URL(officialWebsite.startsWith('http') ? officialWebsite : `https://${officialWebsite}`).hostname.replace(/^www\./, '');
      const brandfetchClientId = process.env.BRANDFETCH_CLIENT_ID?.trim();
      if (brandfetchClientId) {
        resolved = `https://cdn.brandfetch.io/${encodeURIComponent(domain)}/icon?c=${encodeURIComponent(brandfetchClientId)}`;
      } else {
        resolved = `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=128`;
      }
    } catch {
      // Invalid provider website; return initials instead.
    }
  }

  resolved = resolved ?? fallbackUrl ?? null;
  if (resolved) logoCache.set(cacheKey, resolved);
  return resolved;
}
