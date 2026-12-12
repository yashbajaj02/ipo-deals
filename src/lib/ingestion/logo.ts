import crypto from 'crypto';
import { and, asc, desc, eq, gt, gte, inArray, isNotNull, lt, lte, or, isNull, sql } from 'drizzle-orm';
import { db, isDatabaseConfigured } from '@/db';
import { ipoDates, ipos } from '@/db/schema';
import { usageTracker } from './usage-tracker';

type BrandFormat = { src?: unknown; format?: unknown };
type BrandLogo = { type?: unknown; formats?: unknown };

// Explicit domains are accepted only where an issuer filing identifies them.
const VERIFIED_ISSUER_DOMAIN_OVERRIDES: Record<string, readonly string[]> = {
  // The issuer-hosted RHP documents for these companies resolve directly to
  // their corporate domains; the domains are never inferred from IPO names.
  cloud: ['cloudinteriors.in'],
  motheragri: ['motheragrifood.com'],
  // The RHP names incredholdings.com as the issuer site and uses an @incred.com
  // compliance contact. Brandfetch did not index the issuer site, so try the
  // filing-confirmed InCred brand domain as a single explicit fallback.
  incr: ['incred.com'],
};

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
    await usageTracker.lockProvider('brandfetch', usageTracker.getProviderRetryAt(response), `Brandfetch HTTP ${response.status}.`);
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
    await usageTracker.lockProvider('cloudinary', usageTracker.getProviderRetryAt(response), `Cloudinary HTTP ${response.status}.`);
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
export async function refreshNextIpoLogo(options?: { slug?: string; retryNotFound?: boolean }) {
  if (!isDatabaseConfigured()) return { status: 'skipped', reason: 'database_unconfigured' } as const;
  const brandKey = process.env.BRANDFETCH_API_KEY?.trim();
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME?.trim();
  const cloudKey = process.env.CLOUDINARY_API_KEY?.trim();
  const cloudSecret = process.env.CLOUDINARY_API_SECRET?.trim();
  if (!brandKey || !cloudName || !cloudKey || !cloudSecret) {
    return { status: 'skipped', reason: 'brandfetch_or_cloudinary_unconfigured' } as const;
  }

  const now = new Date();
  const retryBefore = new Date(now.getTime() - 10 * 60 * 1000);
  const abandonedBefore = new Date(now.getTime() - 20 * 60 * 1000);
  const today = usageTracker.getTodayDateStr();
  const listedLogoCutoff = new Date(`${today}T00:00:00.000Z`);
  listedLogoCutoff.setUTCDate(listedLogoCutoff.getUTCDate() - 15);
  const recentListedLogoWindow = and(
    eq(ipos.status, 'LISTED'),
    isNotNull(ipoDates.listingDate),
    gte(ipoDates.listingDate, listedLogoCutoff.toISOString().slice(0, 10)),
    lte(ipoDates.listingDate, today),
  );
  const activeOffering = or(
    and(
      isNotNull(ipoDates.offerStartDate),
      lte(ipoDates.offerStartDate, today),
      or(isNull(ipoDates.offerEndDate), gte(ipoDates.offerEndDate, today)),
    ),
    and(
      isNotNull(ipoDates.offerEndDate),
      lt(ipoDates.offerEndDate, today),
      or(isNull(ipoDates.listingDate), gt(ipoDates.listingDate, today)),
    ),
  );
  const activeNonListedLogoWindow = and(
    inArray(ipos.status, ['UPCOMING', 'OPEN', 'CLOSED']),
    or(activeOffering, eq(ipos.status, 'UPCOMING')),
    or(isNull(ipoDates.listingDate), gt(ipoDates.listingDate, today)),
  );
  const eligibleLogoWindow = or(activeNonListedLogoWindow, recentListedLogoWindow);

  // Repair duplicate rows from a prior overlapping invocation before applying
  // retry gates. A valid logo for the same verified issuer website is reusable
  // without any additional Brandfetch or Cloudinary request.
  await db.execute(sql`
    WITH ist_today AS (
      SELECT (NOW() AT TIME ZONE 'Asia/Kolkata')::date AS day
    ), active_rows AS (
      SELECT i.id, i.official_website
      FROM ipos AS i
      JOIN ipo_dates AS d ON d.ipo_id = i.id
      CROSS JOIN ist_today AS t
      WHERE i.is_archived = FALSE
        AND i.category IN ('MAINBOARD', 'SME')
        AND i.logo_url IS NULL
        AND i.official_website IS NOT NULL
        AND (
          (i.status IN ('UPCOMING', 'OPEN', 'CLOSED')
            AND (d.listing_date IS NULL OR d.listing_date > t.day)
            AND (i.status = 'UPCOMING' OR
              (d.offer_start_date IS NOT NULL AND d.offer_start_date <= t.day
                AND (d.offer_end_date IS NULL OR d.offer_end_date >= t.day))
              OR
              (d.offer_end_date IS NOT NULL AND d.offer_end_date < t.day
                AND (d.listing_date IS NULL OR d.listing_date > t.day))
            ))
          OR (i.status = 'LISTED' AND d.listing_date BETWEEN t.day - 15 AND t.day)
        )
    ), best_logo AS (
      SELECT DISTINCT ON (i.official_website)
        i.official_website, i.logo_url, i.logo_source, i.logo_fetched_at
      FROM ipos AS i
      WHERE i.is_archived = FALSE
        AND i.official_website IS NOT NULL
        AND i.logo_url IS NOT NULL
        AND i.logo_source = 'brandfetch-cloudinary'
      ORDER BY i.official_website, i.logo_fetched_at DESC NULLS LAST, i.updated_at DESC
    ), reused AS (
      UPDATE ipos AS target
      SET logo_url = best_logo.logo_url,
          logo_source = best_logo.logo_source,
          logo_fetched_at = best_logo.logo_fetched_at,
          logo_attempted_at = NOW(),
          logo_status = 'verified'
      FROM active_rows
      JOIN best_logo USING (official_website)
      WHERE target.id = active_rows.id
        AND target.logo_url IS NULL
      RETURNING target.id
    )
    SELECT COUNT(*)::int AS copied FROM reused
  `);

  const eligibleAttempt = or(
    isNull(ipos.logoAttemptedAt),
    and(eq(ipos.logoStatus, 'error'), lt(ipos.logoAttemptedAt, retryBefore)),
    and(eq(ipos.logoStatus, 'processing'), lt(ipos.logoAttemptedAt, abandonedBefore)),
    ...(options?.retryNotFound ? [eq(ipos.logoStatus, 'not_found')] : []),
  );
  const activeTarget = and(
    eq(ipos.isArchived, false),
    inArray(ipos.category, ['MAINBOARD', 'SME']),
    eligibleLogoWindow,
    isNull(ipos.logoUrl),
    isNotNull(ipos.officialWebsite),
    eligibleAttempt,
  );
  const [target] = await db.select({ id: ipos.id, slug: ipos.slug, officialWebsite: ipos.officialWebsite })
    .from(ipos)
    .leftJoin(ipoDates, eq(ipoDates.ipoId, ipos.id))
    .where(options?.slug ? and(activeTarget, eq(ipos.slug, options.slug)) : activeTarget)
    .orderBy(asc(ipos.logoAttemptedAt), asc(ipos.updatedAt))
    .limit(1);
  if (!target?.officialWebsite) return { status: 'empty', reason: 'no_verified_website_pending_logo' } as const;

  const domains = VERIFIED_ISSUER_DOMAIN_OVERRIDES[target.slug]
    ?? [normalizeDomain(target.officialWebsite)].filter((value): value is string => Boolean(value));
  const domain = domains[0];
  const siblings = await db.select({ id: ipos.id })
    .from(ipos)
    .leftJoin(ipoDates, eq(ipoDates.ipoId, ipos.id))
    .where(and(
      eq(ipos.isArchived, false),
      eq(ipos.officialWebsite, target.officialWebsite),
      eligibleLogoWindow,
      isNull(ipos.logoUrl),
    ));
  const siblingIds = siblings.map((row) => row.id);
  if (!siblingIds.length) return { status: 'empty', reason: 'no_active_logo_rows_pending' } as const;

  // A duplicate provider row for the same issuer can reuse an already verified
  // logo by exact official website, avoiding a second Brandfetch/Cloudinary call.
  const [cached] = await db.select({
    logoUrl: ipos.logoUrl,
    logoSource: ipos.logoSource,
    logoFetchedAt: ipos.logoFetchedAt,
  }).from(ipos)
    .where(and(
      eq(ipos.isArchived, false),
      eq(ipos.officialWebsite, target.officialWebsite),
      isNotNull(ipos.logoUrl),
      eq(ipos.logoSource, 'brandfetch-cloudinary'),
    ))
    .orderBy(desc(ipos.logoFetchedAt))
    .limit(1);
  if (cached?.logoUrl) {
    await db.update(ipos).set({
      logoUrl: cached.logoUrl,
      logoSource: cached.logoSource || 'brandfetch-cloudinary',
      logoFetchedAt: cached.logoFetchedAt || now,
      logoAttemptedAt: now,
      logoStatus: 'verified',
    }).where(and(inArray(ipos.id, siblingIds), isNull(ipos.logoUrl)));
    return { status: 'reused', slug: target.slug, domain } as const;
  }

  if (!usageTracker.hasQuota('brandfetch') || !usageTracker.hasQuota('cloudinary')) {
    return { status: 'skipped', reason: 'logo_provider_cooldown' } as const;
  }

  // Claim every active duplicate row sharing this exact, pre-verified website
  // before calling providers. The guarded update prevents overlapping cron
  // invocations from requesting the same issuer logo twice.
  const claimed = await db.update(ipos).set({ logoStatus: 'processing', logoAttemptedAt: now })
    .where(and(
      inArray(ipos.id, siblingIds),
      eq(ipos.isArchived, false),
      isNull(ipos.logoUrl),
      eligibleAttempt,
    ))
    .returning({ id: ipos.id });
  const claimedIds = claimed.map((row) => row.id);
  if (!claimedIds.length) return { status: 'skipped', reason: 'logo_claimed_by_another_worker' } as const;

  if (!domain) {
    await db.update(ipos).set({ logoStatus: 'not_found', logoAttemptedAt: now }).where(inArray(ipos.id, claimedIds));
    return { status: 'not_found', slug: target.slug } as const;
  }

  try {
    let sourceUrl: string | null = null;
    let matchedDomain: string | undefined;
    for (const candidateDomain of domains) {
      sourceUrl = await lookupOfficialBrandLogo(candidateDomain);
      if (sourceUrl) {
        matchedDomain = candidateDomain;
        break;
      }
    }
    if (!sourceUrl) {
      await db.update(ipos).set({ logoStatus: 'not_found', logoAttemptedAt: now }).where(inArray(ipos.id, claimedIds));
      return { status: 'not_found', slug: target.slug, domain } as const;
    }
    const hostedUrl = await uploadLogoToCloudinary(sourceUrl, target.slug);
    if (!hostedUrl) {
      await db.update(ipos).set({ logoStatus: 'error', logoAttemptedAt: now }).where(inArray(ipos.id, claimedIds));
      return { status: 'error', slug: target.slug, reason: 'cloudinary_upload_failed' } as const;
    }
    await db.update(ipos).set({
      logoUrl: hostedUrl,
      logoSource: 'brandfetch-cloudinary',
      logoFetchedAt: now,
      logoAttemptedAt: now,
      logoStatus: 'verified',
    }).where(inArray(ipos.id, claimedIds));
    return { status: 'saved', slug: target.slug, domain: matchedDomain ?? domain } as const;
  } catch (error) {
    await db.update(ipos).set({ logoStatus: 'error', logoAttemptedAt: now }).where(inArray(ipos.id, claimedIds));
    return { status: 'error', slug: target.slug, reason: error instanceof Error ? error.message : 'logo_fetch_failed' } as const;
  }
}
