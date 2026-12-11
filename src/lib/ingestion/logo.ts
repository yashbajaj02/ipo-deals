import crypto from 'crypto';
import { and, asc, eq, isNotNull, lt, or, isNull } from 'drizzle-orm';
import { db, isDatabaseConfigured } from '@/db';
import { ipos } from '@/db/schema';
import { usageTracker } from './usage-tracker';

type BrandFormat = { src?: unknown; format?: unknown };
type BrandLogo = { type?: unknown; formats?: unknown };

function normalizeDomain(value: string): string | null {
  try {
    const candidate = value.startsWith('http://') || value.startsWith('https://') ? value : `https://${value}`;
    const url = new URL(candidate);
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    if (!host || host === 'localhost' || !host.includes('.')) return null;
    return host;
  } catch {
    return null;
  }
}

function isVerifiedBrandDomain(returnedDomain: unknown, expectedDomain: string): boolean {
  if (typeof returnedDomain !== 'string') return false;
  return normalizeDomain(returnedDomain) === expectedDomain;
}

function pickBrandLogo(body: Record<string, unknown>): string | null {
  if (!Array.isArray(body.logos)) return null;
  const logos = body.logos as BrandLogo[];
  const candidates = logos.flatMap((logo) => {
    const formats = Array.isArray(logo.formats) ? logo.formats as BrandFormat[] : [];
    const preference = String(logo.type || '').toLowerCase();
    return formats
      .filter((format) => typeof format.src === 'string')
      .map((format) => ({
        src: String(format.src),
        score: (preference === 'icon' ? 4 : preference === 'logo' ? 3 : 1) +
          (String(format.format || '').toLowerCase() === 'svg' ? 2 : 0),
      }));
  }).sort((a, b) => b.score - a.score);

  for (const candidate of candidates) {
    try {
      const url = new URL(candidate.src);
      if (url.protocol === 'https:' && url.hostname.toLowerCase() === 'cdn.brandfetch.io') return url.href;
    } catch {
      // Ignore malformed URLs in the provider response.
    }
  }
  return null;
}

function cloudinarySignature(params: Record<string, string>, secret: string): string {
  const canonical = Object.entries(params)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => `${key}=${value}`)
    .join('&');
  return crypto.createHash('sha1').update(`${canonical}${secret}`).digest('hex');
}

async function lookupOfficialBrandLogo(domain: string): Promise<string | null> {
  const apiKey = process.env.BRANDFETCH_API_KEY?.trim();
  if (!apiKey) return null;
  if (!await usageTracker.reserveRequest('brandfetch', { details: { endpoint: 'brands/domain', domain } })) {
    throw new Error('Brandfetch daily or pacing quota is unavailable');
  }

  const response = await fetch(`https://api.brandfetch.io/v2/brands/domain/${encodeURIComponent(domain)}`, {
    headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(15_000),
  });
  if (response.status === 429 || response.status >= 500) {
    const [year, month, day] = usageTracker.getTodayDateStr().split('-').map(Number);
    await usageTracker.lockProvider('brandfetch', new Date(Date.UTC(year, month - 1, day + 1, -5, -30)), `Brandfetch HTTP ${response.status}; retry deferred until next IST day.`);
    throw new Error(`Brandfetch returned HTTP ${response.status}`);
  }
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Brandfetch returned HTTP ${response.status}`);
  const body = await response.json() as Record<string, unknown>;
  if (!isVerifiedBrandDomain(body.domain, domain)) return null;
  return pickBrandLogo(body);
}

async function uploadLogoToCloudinary(sourceUrl: string, slug: string): Promise<string | null> {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME?.trim();
  const apiKey = process.env.CLOUDINARY_API_KEY?.trim();
  const apiSecret = process.env.CLOUDINARY_API_SECRET?.trim();
  if (!cloudName || !apiKey || !apiSecret) return null;
  if (!await usageTracker.reserveRequest('cloudinary', { details: { endpoint: 'image/upload', slug } })) return null;

  const timestamp = String(Math.floor(Date.now() / 1000));
  const publicId = `ipo-companies/${slug}`;
  const signatureParams = { overwrite: 'false', public_id: publicId, timestamp };
  const form = new FormData();
  form.set('file', sourceUrl);
  form.set('api_key', apiKey);
  form.set('timestamp', timestamp);
  form.set('public_id', publicId);
  form.set('overwrite', 'false');
  form.set('signature', cloudinarySignature(signatureParams, apiSecret));

  const response = await fetch(`https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/image/upload`, {
    method: 'POST',
    body: form,
    signal: AbortSignal.timeout(30_000),
  });
  if (response.status === 429 || response.status >= 500) {
    const [year, month, day] = usageTracker.getTodayDateStr().split('-').map(Number);
    await usageTracker.lockProvider('cloudinary', new Date(Date.UTC(year, month - 1, day + 1, -5, -30)), `Cloudinary HTTP ${response.status}; retry deferred until next IST day.`);
    throw new Error(`Cloudinary returned HTTP ${response.status}`);
  }
  if (!response.ok) return null;
  const body = await response.json() as Record<string, unknown>;
  if (typeof body.secure_url !== 'string') return null;
  try {
    const url = new URL(body.secure_url);
    return url.protocol === 'https:' && url.hostname.endsWith('cloudinary.com') ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * Fetch at most one issuer's logo per scheduled research invocation. The feed's
 * explicit official website is the only lookup key; an unmatched domain or
 * non-Brandfetch asset is never persisted. Transient quota/network errors are
 * retried on a later scheduled run, while a definitive no-logo result is
 * recorded once so the app can continue showing initials without repeat calls.
 */
export async function refreshNextIpoLogo() {
  if (!isDatabaseConfigured()) return { status: 'skipped', reason: 'database_unconfigured' } as const;
  const brandKey = process.env.BRANDFETCH_API_KEY?.trim();
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME?.trim();
  const cloudKey = process.env.CLOUDINARY_API_KEY?.trim();
  const cloudSecret = process.env.CLOUDINARY_API_SECRET?.trim();
  if (!brandKey || !cloudName || !cloudKey || !cloudSecret) {
    return { status: 'skipped', reason: 'brandfetch_or_cloudinary_unconfigured' } as const;
  }

  const now = new Date();
  const retryBefore = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const [target] = await db.select({ id: ipos.id, slug: ipos.slug, officialWebsite: ipos.officialWebsite })
    .from(ipos)
    .where(and(
      eq(ipos.isArchived, false),
      isNull(ipos.logoUrl),
      isNotNull(ipos.officialWebsite),
      or(isNull(ipos.logoAttemptedAt), and(eq(ipos.logoStatus, 'error'), lt(ipos.logoAttemptedAt, retryBefore))),
    ))
    .orderBy(asc(ipos.logoAttemptedAt), asc(ipos.updatedAt))
    .limit(1);
  if (!target?.officialWebsite) return { status: 'empty', reason: 'no_verified_website_pending_logo' } as const;

  const domain = normalizeDomain(target.officialWebsite);
  if (!domain) {
    await db.update(ipos).set({ logoStatus: 'not_found', logoAttemptedAt: now }).where(eq(ipos.id, target.id));
    return { status: 'not_found', slug: target.slug } as const;
  }

  try {
    const sourceUrl = await lookupOfficialBrandLogo(domain);
    if (!sourceUrl) {
      await db.update(ipos).set({ logoStatus: 'not_found', logoAttemptedAt: now }).where(eq(ipos.id, target.id));
      return { status: 'not_found', slug: target.slug, domain } as const;
    }
    const hostedUrl = await uploadLogoToCloudinary(sourceUrl, target.slug);
    if (!hostedUrl) {
      await db.update(ipos).set({ logoStatus: 'error', logoAttemptedAt: now }).where(eq(ipos.id, target.id));
      return { status: 'error', slug: target.slug, reason: 'cloudinary_upload_failed' } as const;
    }
    await db.update(ipos).set({
      logoUrl: hostedUrl,
      logoSource: 'brandfetch-cloudinary',
      logoFetchedAt: now,
      logoAttemptedAt: now,
      logoStatus: 'verified',
    }).where(eq(ipos.id, target.id));
    return { status: 'saved', slug: target.slug, domain } as const;
  } catch (error) {
    await db.update(ipos).set({ logoStatus: 'error', logoAttemptedAt: now }).where(eq(ipos.id, target.id));
    return { status: 'error', slug: target.slug, reason: error instanceof Error ? error.message : 'logo_fetch_failed' } as const;
  }
}
