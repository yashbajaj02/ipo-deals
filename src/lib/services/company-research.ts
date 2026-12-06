import { isDatabaseConfigured } from '@/db';
import { getIposFromDatabaseOrFallback } from '@/lib/data/ipos';
import { generateGeminiAbout } from './gemini-enrichment';

export async function refreshCompanyResearch(options?: { slug?: string }) {
  const result = { generated: 0, cached: 0, insufficient: 0, failed: 0, deferred: 0, error: '', errors: [] as string[] };
  if (!isDatabaseConfigured() || !(process.env.GEMINI_API_KEY || process.env.GROQ_API_KEY || process.env.GROQ_API_KEY_FALLBACK)) {
    result.error = 'Database or all research provider keys are unconfigured';
    return result;
  }

  const catalog = await getIposFromDatabaseOrFallback();
  if (!catalog.length) {
    result.error = 'No published IPOs available for research';
    return result;
  }
  const ordered = [
    ...catalog.filter((ipo) => ipo.category === 'MAINBOARD'),
    ...catalog.filter((ipo) => ipo.category !== 'MAINBOARD'),
  ].filter((ipo) => (ipo.drhpUrl || ipo.rhpUrl) && (!options?.slug || ipo.slug === options.slug));
  if (options?.slug && !ordered.length) {
    result.error = `IPO slug not found: ${options.slug}`;
    return result;
  }

  // Rotate the starting point daily so one IPO that repeatedly hits a provider
  // error cannot prevent the rest of the catalog from receiving research.
  const day = Math.floor(Date.now() / 86_400_000);
  const start = ordered.length ? day % ordered.length : 0;
  const rotated = [...ordered.slice(start), ...ordered.slice(0, start)];
  const requestLimit = rotated.length;
  let requests = 0;
  for (const company of rotated) {
    if (requests >= requestLimit) {
      result.deferred++;
      continue;
    }

    const summary = await generateGeminiAbout(company.id, company);
    switch (summary.status) {
      case 'CACHED':
        result.cached++;
        break;
      case 'GENERATED':
        result.generated++;
        requests++;
        break;
      case 'FALLBACK_INSUFFICIENT':
        result.insufficient++;
        requests++;
        break;
      case 'FALLBACK_ERROR':
        result.failed++;
        result.errors.push(`${company.slug}: ${summary.error || 'Research failed'}`);
        requests++;
        break;
    }
  }
  return result;
}
