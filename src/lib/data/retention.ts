import { db, isDatabaseConfigured } from '@/db';
import { ipos, ipoDates, ingestionLogs } from '@/db/schema';
import { inArray, lte, sql } from 'drizzle-orm';
import { getISTDateString, getDaysPriorIST } from './ipos';

export const LISTED_IPO_RETENTION_DAYS = 15;

export interface RetentionCleanupResult {
  asOfDate: string;
  retentionDays: number;
  cutoffDate: string;
  deletedCount: number;
  deletedIpoSlugs: string[];
  deletedIpoNames: string[];
  message: string;
}

/**
 * Remove IPOs past the retention window using the listing date. PostgreSQL cascades remove related IPO rows atomically.
 */
export async function cleanupExpiredIpoData(options?: {
  retentionDays?: number;
  asOfDate?: string;
  dryRun?: boolean;
}): Promise<RetentionCleanupResult> {
  const retentionDays = options?.retentionDays ?? LISTED_IPO_RETENTION_DAYS;
  const asOfDate = options?.asOfDate || getISTDateString();
  const cutoffDate = getDaysPriorIST(asOfDate, retentionDays);
  const dryRun = options?.dryRun ?? false;

  if (!isDatabaseConfigured()) {
    return {
      asOfDate,
      retentionDays,
      cutoffDate,
      deletedCount: 0,
      deletedIpoSlugs: [],
      deletedIpoNames: [],
      message: 'Database not configured. No records cleaned.',
    };
  }

  const expired = db
    .select({ id: ipoDates.ipoId })
    .from(ipoDates)
    .where(lte(ipoDates.listingDate, cutoffDate));

  const columns = { slug: ipos.slug, companyName: ipos.companyName };
  const expiredIpos = dryRun
    ? await db.select(columns).from(ipos).where(inArray(ipos.id, expired))
    : (await db.execute<{ slug: string; companyName: string }>(sql`
        WITH removed AS (
          DELETE FROM ${ipos}
          WHERE ${inArray(ipos.id, expired)}
          RETURNING id, slug, company_name
        ), trimmed_quotes AS (
          UPDATE ${ingestionLogs}
          SET details = details - ARRAY(SELECT id::text FROM removed)
          WHERE status = 'MARKET_QUOTES'
            AND details ?| ARRAY(SELECT id::text FROM removed)
        )
        SELECT slug, company_name AS "companyName" FROM removed
      `)).rows;

  return {
    asOfDate,
    retentionDays,
    cutoffDate,
    deletedCount: expiredIpos.length,
    deletedIpoSlugs: expiredIpos.map((ipo) => ipo.slug),
    deletedIpoNames: expiredIpos.map((ipo) => ipo.companyName),
    message: dryRun ? `Would remove ${expiredIpos.length} expired IPOs.` : `Removed ${expiredIpos.length} expired IPOs.`,
  };
}
