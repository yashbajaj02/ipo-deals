import { db, isDatabaseConfigured } from '@/db';
import { ipos, ipoDates, ipoGmpHistory } from '@/db/schema';
import { sql } from 'drizzle-orm';
import { cleanupExpiredIpoData } from './retention';

export async function refreshIpoLifecycle() {
  if (!isDatabaseConfigured()) return { updated: 0, frozen: 0, archived: 0, deleted: 0, skipped: true };
  const staged = await db.execute<{ updated: number }>(sql`
    WITH ist_today AS (
      SELECT
        (NOW() AT TIME ZONE 'Asia/Kolkata')::date AS day,
        (NOW() AT TIME ZONE 'Asia/Kolkata')::time AS local_time
    ), updated_rows AS (
      UPDATE ${ipos} AS i
      SET status = CASE
        WHEN d.listing_date IS NOT NULL AND d.listing_date <= t.day THEN 'LISTED'::ipo_status
        WHEN d.offer_end_date IS NOT NULL AND (
          d.offer_end_date < t.day OR (d.offer_end_date = t.day AND t.local_time >= TIME '17:30')
        ) THEN 'CLOSED'::ipo_status
        WHEN d.offer_start_date IS NOT NULL AND d.offer_start_date <= t.day THEN 'OPEN'::ipo_status
        ELSE i.status
      END,
      updated_at = NOW()
      FROM ${ipoDates} AS d CROSS JOIN ist_today AS t
      WHERE d.ipo_id = i.id
        AND i.is_archived = FALSE
        AND i.status <> CASE
          WHEN d.listing_date IS NOT NULL AND d.listing_date <= t.day THEN 'LISTED'::ipo_status
          WHEN d.offer_end_date IS NOT NULL AND (
            d.offer_end_date < t.day OR (d.offer_end_date = t.day AND t.local_time >= TIME '17:30')
          ) THEN 'CLOSED'::ipo_status
          WHEN d.offer_start_date IS NOT NULL AND d.offer_start_date <= t.day THEN 'OPEN'::ipo_status
          ELSE i.status
        END
      RETURNING i.id
    )
    SELECT COUNT(*)::int AS updated FROM updated_rows
  `);

  const frozen = await db.execute<{ frozen: number }>(sql`
    WITH ist_today AS (
      SELECT (NOW() AT TIME ZONE 'Asia/Kolkata')::date AS day
    ), latest_pre_listing AS (
      SELECT DISTINCT ON (g.ipo_id)
        g.ipo_id, g.gmp_amount, g.source_timestamp
      FROM ${ipoGmpHistory} AS g
      LEFT JOIN ${ipoDates} AS d ON d.ipo_id = g.ipo_id
      WHERE d.listing_date IS NULL
         OR g.source_timestamp < ((d.listing_date::text || ' 09:00:00+05:30')::timestamptz)
      ORDER BY g.ipo_id, g.source_timestamp DESC, g.fetched_timestamp DESC
    ), frozen_rows AS (
      UPDATE ${ipos} AS i
      SET last_pre_listing_rumor = latest.gmp_amount,
          last_pre_listing_rumor_at = latest.source_timestamp
      FROM ${ipoDates} AS d CROSS JOIN ist_today AS t CROSS JOIN latest_pre_listing AS latest
      WHERE d.ipo_id = i.id
        AND latest.ipo_id = i.id
        AND i.is_archived = FALSE
        AND (i.status = 'LISTED'::ipo_status OR (d.listing_date IS NOT NULL AND d.listing_date <= t.day))
        AND (i.last_pre_listing_rumor_at IS NULL OR latest.source_timestamp > i.last_pre_listing_rumor_at)
      RETURNING i.id
    )
    SELECT COUNT(*)::int AS frozen FROM frozen_rows
  `);

  const cleanup = await cleanupExpiredIpoData({ retentionDays: 15 });
  return {
    updated: Number(staged.rows[0]?.updated || 0),
    frozen: Number(frozen.rows[0]?.frozen || 0),
    archived: 0,
    deleted: cleanup.deletedCount,
    retention: cleanup,
    skipped: false,
  };
}
