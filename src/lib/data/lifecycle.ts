import { db, isDatabaseConfigured } from '@/db';
import { ipos, ipoDates } from '@/db/schema';
import { sql } from 'drizzle-orm';

export async function refreshIpoLifecycle() {
  if (!isDatabaseConfigured()) return { updated: 0, archived: 0, skipped: true };
  const result = await db.execute<{ updated: number; archived: number }>(sql`
    WITH staged AS (
      UPDATE ${ipos} AS i
      SET status = CASE
        WHEN d.listing_date IS NOT NULL AND d.listing_date <= CURRENT_DATE THEN 'LISTED'::ipo_status
        WHEN d.offer_end_date IS NOT NULL AND d.offer_end_date < CURRENT_DATE THEN 'CLOSED'::ipo_status
        WHEN d.offer_start_date IS NOT NULL AND d.offer_start_date <= CURRENT_DATE THEN 'OPEN'::ipo_status
        ELSE i.status
      END,
      updated_at = NOW()
      FROM ${ipoDates} AS d
      WHERE d.ipo_id = i.id
        AND i.is_archived = FALSE
        AND i.status <> CASE
          WHEN d.listing_date IS NOT NULL AND d.listing_date <= CURRENT_DATE THEN 'LISTED'::ipo_status
          WHEN d.offer_end_date IS NOT NULL AND d.offer_end_date < CURRENT_DATE THEN 'CLOSED'::ipo_status
          WHEN d.offer_start_date IS NOT NULL AND d.offer_start_date <= CURRENT_DATE THEN 'OPEN'::ipo_status
          ELSE i.status
        END
      RETURNING i.id
    ), archived AS (
      UPDATE ${ipos} AS i
      SET is_archived = TRUE, updated_at = NOW()
      FROM ${ipoDates} AS d
      WHERE d.ipo_id = i.id
        AND i.status = 'LISTED'::ipo_status
        AND d.listing_date IS NOT NULL
        AND d.listing_date < CURRENT_DATE - INTERVAL '90 days'
        AND i.is_archived = FALSE
      RETURNING i.id
    )
    SELECT (SELECT COUNT(*)::int FROM staged) AS updated, (SELECT COUNT(*)::int FROM archived) AS archived
  `);
  return { updated: Number(result.rows[0]?.updated || 0), archived: Number(result.rows[0]?.archived || 0), skipped: false };
}
