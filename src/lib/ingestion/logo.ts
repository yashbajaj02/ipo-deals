const ISIN_PATTERN = /^[A-Z]{2}[A-Z0-9]{9}[0-9]$/i;
const logoCache = new Map<string, string | null>();

function logoSearchTokens(value: string): string[] {
  return value.toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/\b(limited|ltd|private|india|holdings|company|corporation|corporate|technologies|technology)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length >= 3);
}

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
  fallbackUrl,
}: {
  isin?: string | null;
  symbol?: string | null;
  brandSlug?: string | null;
  companyName?: string | null;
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

  const brandfetchClientId = process.env.BRANDFETCH_CLIENT_ID?.trim();
  if (brandfetchClientId) {
    for (const query of [symbol, companyName, brandSlug].filter((value): value is string => Boolean(value?.trim()))) {
      try {
        const searchUrl = `https://api.brandfetch.io/v2/search/${encodeURIComponent(query.trim())}?c=${encodeURIComponent(brandfetchClientId)}`;
        const response = await fetchWithTimeout(searchUrl, { headers: { Accept: 'application/json' } });
        if (!response.ok) continue;
        const results = await response.json() as Array<{ icon?: unknown; domain?: unknown; name?: unknown }>;
        const wanted = logoSearchTokens(query);
        const match = Array.isArray(results)
          ? results.find((result) => {
              const name = typeof result.name === 'string' ? logoSearchTokens(result.name) : [];
              return wanted.length > 0 && wanted.every((token) => name.includes(token))
                && (typeof result.icon === 'string' || typeof result.domain === 'string');
            })
          : undefined;
        if (typeof match?.icon === 'string' && match.icon.startsWith('https://')) {
          resolved = match.icon;
          break;
        }
        if (typeof match?.domain === 'string' && match.domain.trim()) {
          resolved = `https://cdn.brandfetch.io/${encodeURIComponent(match.domain.trim())}/icon?c=${encodeURIComponent(brandfetchClientId)}`;
          break;
        }
      } catch {
        // Continue to the other free logo sources.
      }
    }
  }

  if (resolved) {
    logoCache.set(cacheKey, resolved);
    return resolved;
  }

  for (const key of [symbol, brandSlug, companyName].filter((value): value is string => Boolean(value?.trim()))) {
    const url = `https://api.dharun.dev/v1/logos/${encodeURIComponent(key.trim())}`;
    try {
      const apiKey = process.env.DHARUN_API_KEY?.trim();
      const response = await fetchWithTimeout(url, {
        method: 'GET',
        headers: apiKey ? { 'x-api-key': apiKey } : undefined,
      });
      if (response.ok) {
        resolved = url;
        break;
      }
    } catch {
      // Continue to the configured fallback or initials badge.
    }
  }

  resolved = resolved ?? fallbackUrl ?? null;
  logoCache.set(cacheKey, resolved);
  return resolved;
}
