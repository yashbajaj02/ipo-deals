import { db, isDatabaseConfigured } from '@/db';
import { ipos, ipoDates, ipoGmpHistory } from '@/db/schema';
import { sql } from 'drizzle-orm';
import { cleanupExpiredIpoData } from './retention';

export async function refreshIpoLifecycle() {
  if (!isDatabaseConfigured()) return { updated: 0, frozen: 0, archived: 0, deleted: 0, skipped: true };
  const staged = await db.execute<{ updated: number; frozen: number }>(sql`
    WITH ist_today AS (
      SELECT (NOW() AT TIME ZONE 'Asia/Kolkata')::date AS day,
             (NOW() AT TIME ZONE 'Asia/Kolkata')::time AS local_time
    ), transitions AS (
      SELECT i.id, i.status AS previous_status, d.listing_date,
        CASE
          WHEN i.status = 'LISTED' THEN i.status
          WHEN d.listing_date < t.day OR (d.listing_date = t.day AND t.local_time >= TIME '10:00')
            THEN 'LISTED'::ipo_status
          WHEN d.offer_end_date < t.day OR (d.offer_end_date = t.day AND t.local_time >= TIME '17:30')
            THEN 'CLOSED'::ipo_status
          WHEN d.offer_start_date <= t.day THEN 'OPEN'::ipo_status
          ELSE i.status
        END AS next_status
      FROM ${ipos} i JOIN ${ipoDates} d ON d.ipo_id = i.id CROSS JOIN ist_today t
      WHERE NOT i.is_archived
    ), updated_rows AS (
      UPDATE ${ipos} i
      SET status = t.next_status,
          last_pre_listing_rumor = COALESCE(g.gmp_amount, i.last_pre_listing_rumor),
          last_pre_listing_rumor_at = COALESCE(g.source_timestamp, i.last_pre_listing_rumor_at),
          updated_at = NOW()
      FROM transitions t LEFT JOIN LATERAL (
        SELECT gmp_amount, source_timestamp FROM ${ipoGmpHistory}
        WHERE ipo_id = t.id AND t.next_status = 'LISTED'
          AND source_timestamp < ((t.listing_date::text || ' 10:00:00+05:30')::timestamptz)
          AND fetched_timestamp < ((t.listing_date::text || ' 10:00:00+05:30')::timestamptz)
        ORDER BY source_timestamp DESC, fetched_timestamp DESC
        LIMIT 1
      ) g ON TRUE
      WHERE i.id = t.id AND i.status = t.previous_status AND t.next_status <> t.previous_status
      RETURNING g.source_timestamp IS NOT NULL AS frozen
    )
    SELECT COUNT(*)::int AS updated, COUNT(*) FILTER (WHERE frozen)::int AS frozen FROM updated_rows
  `);

  const cleanup = await cleanupExpiredIpoData({ retentionDays: 15 });
  return {
    updated: Number(staged.rows[0]?.updated || 0),
    frozen: Number(staged.rows[0]?.frozen || 0),
    archived: 0,
    deleted: cleanup.deletedCount,
    retention: cleanup,
    skipped: false,
  };
}
