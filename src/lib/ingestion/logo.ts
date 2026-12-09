const ISIN_PATTERN = /^[A-Z]{2}[A-Z0-9]{9}[0-9]$/i;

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
  if (isin && ISIN_PATTERN.test(isin)) {
    const base = `https://company-logo.shareperks.in/logo/${encodeURIComponent(isin.toUpperCase())}`;
    try {
      const metadata = await fetchWithTimeout(`${base}.json`);
      if (metadata.ok) {
        const icon = `${base}/icon.svg`;
        const iconResponse = await fetchWithTimeout(icon, { method: 'HEAD' });
        if (iconResponse.ok) return icon;
      }
    } catch {
      // Continue to the next free source.
    }
  }

  for (const key of [symbol, brandSlug, companyName].filter((value): value is string => Boolean(value?.trim()))) {
    const url = `https://api.dharun.dev/v1/logos/${encodeURIComponent(key.trim())}`;
    try {
      const apiKey = process.env.DHARUN_API_KEY?.trim();
      const response = await fetchWithTimeout(url, {
        method: 'GET',
        headers: apiKey ? { 'x-api-key': apiKey } : undefined,
      });
      if (response.ok) return url;
    } catch {
      // Continue to the configured fallback or initials badge.
    }
  }

  return fallbackUrl ?? null;
}
