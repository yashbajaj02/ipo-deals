import { and, eq, or } from 'drizzle-orm';
import { db, isDatabaseConfigured } from '@/db';
import { ipoDates, ipos, ingestionLogs } from '@/db/schema';
import { isCanonicalIpo } from '@/lib/ingestion/canonical';
import { readResearchSummary } from '@/lib/data/research-summary';
import { generateGeminiAbout, RESEARCH_PIPELINE_VERSION } from './gemini-enrichment';
import { refreshNextIpoLogo } from '@/lib/ingestion/logo';

const MAX_RESEARCH_IPOS_PER_RUN = 3;
const IPO_RESEARCH_PAUSE_MS = 3_000;

function hasValue(value: unknown): boolean {
  return value != null && !/^(?:|[-—]|unavailable|not available|unknown|n\/a|tba)$/i.test(String(value).trim());
}

function isStaticResearchComplete(row: {
  aiDescription: string | null;
  strengths: unknown;
  risks: unknown;
  faceValue: unknown;
  freshIssueCrores: unknown;
  ofsCrores: unknown;
  listingExchange: string | null;
  registrar: string | null;
  officialWebsite: string | null;
  logoUrl: string | null;
}): boolean {
  const summary = readResearchSummary(row.aiDescription);
  const fieldCached = (dbValue: unknown, researchValue?: { value: string }) => hasValue(dbValue) || hasValue(researchValue?.value);
  return Boolean(summary.text && summary.sources?.length) &&
    Array.isArray(row.strengths) && row.strengths.length > 0 &&
    Array.isArray(row.risks) && row.risks.length > 0 &&
    fieldCached(row.faceValue, summary.issue?.faceValue) &&
    fieldCached(row.freshIssueCrores, summary.issue?.freshIssue) &&
    fieldCached(row.ofsCrores, summary.issue?.offerForSale) &&
    fieldCached(row.listingExchange, summary.issue?.listingExchange) &&
    fieldCached(row.registrar, summary.issue?.registrar) &&
    (hasValue(row.officialWebsite) || hasValue(row.logoUrl));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function istDay(value: Date | null | undefined): string | null {
  if (!value || Number.isNaN(value.getTime())) return null;
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(value);
}

function isWithinVisiblePastWindow(listingDate: string | null | undefined, asOfDate: string): boolean {
  if (!listingDate) return false;
  const cutoff = new Date(`${asOfDate}T00:00:00.000Z`);
  cutoff.setUTCDate(cutoff.getUTCDate() - 7);
  const date = listingDate.slice(0, 10);
  return date >= cutoff.toISOString().slice(0, 10) && date <= asOfDate;
}

/**
 * Process up to three incomplete canonical IPOs per invocation. The Worker
 * calls this in ten-minute slots; the durable Neon quota gate independently
 * enforces provider spacing across concurrent isolates.
 */
export async function refreshCompanyResearch(options?: { slug?: string }) {
  const result = { generated: 0, cached: 0, insufficient: 0, failed: 0, deferred: 0, error: '', errors: [] as string[] };
  if (!isDatabaseConfigured() || !(process.env.GEMINI_API_KEY || process.env.GROQ_API_KEY || process.env.TAVILY_API_KEY)) {
    result.error = 'Database or a research provider key is unconfigured';
    return result;
  }

  const rows = await db.select({
    id: ipos.id,
    status: ipos.status,
    listingDate: ipoDates.listingDate,
    aiDescription: ipos.aiDescription,
    logoUrl: ipos.logoUrl,
    officialWebsite: ipos.officialWebsite,
    aiGeneratedAt: ipos.aiGeneratedAt,
    aiModelVersion: ipos.aiModelVersion,
    slug: ipos.slug,
    // isCanonicalIpo needs stable exchange identifiers. Leaving these out of
    // the projection filtered every row out, so scheduled research silently
    // returned zero candidates and never reached Gemini or Groq.
    symbol: ipos.symbol,
    isin: ipos.isin,
    companyName: ipos.companyName,
    category: ipos.category,
    description: ipos.description,
    strengths: ipos.strengths,
    risks: ipos.risks,
    priceBandMin: ipos.priceBandMin,
    priceBandMax: ipos.priceBandMax,
    lotSize: ipos.lotSize,
    issueSizeCrores: ipos.issueSizeCrores,
    faceValue: ipos.faceValue,
    freshIssueCrores: ipos.freshIssueCrores,
    ofsCrores: ipos.ofsCrores,
    listingExchange: ipos.listingExchange,
    registrar: ipos.registrar,
    drhpUrl: ipos.drhpUrl,
    rhpUrl: ipos.rhpUrl,
  }).from(ipos)
    .leftJoin(ipoDates, eq(ipoDates.ipoId, ipos.id))
    .where(and(
      eq(ipos.isArchived, false),
      or(eq(ipos.category, 'MAINBOARD'), eq(ipos.category, 'SME')),
    ));

  // Include source-less JSON research written by older worker revisions. A
  // summary with at least one validated HTTPS source is permanently cached.
  const today = istDay(new Date());
  const missing = rows.filter((row) => {
    const pipelineChanged = row.aiModelVersion !== RESEARCH_PIPELINE_VERSION;
    const visibleInApp = row.status !== 'LISTED' || isWithinVisiblePastWindow(row.listingDate, today || '');
    return visibleInApp && isCanonicalIpo(row) && (!options?.slug || row.slug === options.slug) &&
    !isStaticResearchComplete(row) &&
    // A model-pipeline change makes a same-day failed attempt eligible once
    // under the new model. After that attempt records the current version,
    // failed/insufficient rows wait until the next IST day instead of looping.
    (pipelineChanged || istDay(row.aiGeneratedAt) !== today);
  });
  if (options?.slug && !rows.some((row) => row.slug === options.slug)) {
    result.error = `IPO slug not found or already has source-backed research: ${options.slug}`;
    return result;
  }
  if (!missing.length) return result;

  const slot = Math.floor(Date.now() / (10 * 60 * 1000));
  const boards = slot % 2 === 0 ? ['MAINBOARD', 'SME'] : ['SME', 'MAINBOARD'];
  const queues = boards.map((board) => {
    const rows = missing.filter((row) => row.category === board)
      .sort((a, b) => a.slug.localeCompare(b.slug));
    if (rows.length === 0) return rows;
    const start = Math.floor(slot / 2) % rows.length;
    return [...rows.slice(start), ...rows.slice(0, start)];
  });
  const candidates: typeof missing = [];
  while (candidates.length < Math.min(MAX_RESEARCH_IPOS_PER_RUN, missing.length)) {
    for (const queue of queues) {
      const candidate = queue.shift();
      if (candidate) candidates.push(candidate);
      if (candidates.length === MAX_RESEARCH_IPOS_PER_RUN) break;
    }
  }
  result.deferred = missing.length - candidates.length;

  for (const [index, company] of candidates.entries()) {
    if (index > 0) await sleep(IPO_RESEARCH_PAUSE_MS);
    const summary = await generateGeminiAbout(company.id, {
      companyName: company.companyName,
      category: company.category,
      description: company.description,
      strengths: company.strengths,
      risks: company.risks,
      officialWebsite: company.officialWebsite,
      slug: company.slug,
      rhpUrl: company.rhpUrl,
      drhpUrl: company.drhpUrl,
      priceBandMin: company.priceBandMin == null ? null : Number(company.priceBandMin),
      priceBandMax: company.priceBandMax == null ? null : Number(company.priceBandMax),
      lotSize: company.lotSize,
      issueSizeCrores: company.issueSizeCrores == null ? null : Number(company.issueSizeCrores),
      faceValue: company.faceValue == null ? null : Number(company.faceValue),
      freshIssueCrores: company.freshIssueCrores == null ? null : Number(company.freshIssueCrores),
      ofsCrores: company.ofsCrores == null ? null : Number(company.ofsCrores),
      listingExchange: company.listingExchange,
      registrar: company.registrar,
    });
    const logoResult = company.logoUrl ? { status: 'cached' as const } : await refreshNextIpoLogo({ slug: company.slug }).catch((error) => ({
      status: 'error' as const,
      reason: error instanceof Error ? error.message : 'logo_backfill_failed',
    }));

    const researchSaved = summary.status === 'GENERATED';
    const httpStatus = summary.error?.match(/HTTP\s+(\d{3})/i)?.[1];
    await db.insert(ingestionLogs).values({
      status: researchSaved ? 'RESEARCH_SAVED' : 'RESEARCH_FAILED',
      recordsProcessed: researchSaved ? 1 : 0,
      details: {
        action: 'ipo_research_outcome',
        slug: company.slug,
        companyName: company.companyName,
        result: summary.status,
        logoResult,
        modelVersion: summary.aiModelVersion,
        ...(httpStatus ? { httpStatus: Number(httpStatus) } : {}),
        ...(summary.error ? { error: summary.error.slice(0, 500) } : {}),
      },
    });

    switch (summary.status) {
      case 'CACHED': result.cached++; break;
      case 'GENERATED': result.generated++; break;
      case 'FALLBACK_INSUFFICIENT': result.insufficient++; break;
      case 'FALLBACK_ERROR':
        result.failed++;
        result.errors.push(`${company.slug}: ${summary.error || 'Research failed'}`);
        break;
    }
  }
  return result;
}
