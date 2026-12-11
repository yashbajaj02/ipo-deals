ALTER TABLE "ipos" ADD COLUMN IF NOT EXISTS "official_website" text;
--> statement-breakpoint
ALTER TABLE "ipos" ADD COLUMN IF NOT EXISTS "logo_attempted_at" timestamptz;
--> statement-breakpoint
ALTER TABLE "ipos" ADD COLUMN IF NOT EXISTS "logo_status" varchar(20);
--> statement-breakpoint
ALTER TABLE "ipos" ADD COLUMN IF NOT EXISTS "last_pre_listing_rumor" numeric(10, 2);
--> statement-breakpoint
ALTER TABLE "ipos" ADD COLUMN IF NOT EXISTS "last_pre_listing_rumor_at" timestamptz;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ipo_market_quotes" (
  "ipo_id" uuid PRIMARY KEY REFERENCES "ipos"("id") ON DELETE CASCADE,
  "source" varchar(100),
  "ltp" numeric(10, 2) NOT NULL,
  "change" numeric(10, 2),
  "change_percent" numeric(8, 2),
  "previous_close" numeric(10, 2),
  "volume" numeric(20, 0),
  "last_updated" timestamptz NOT NULL,
  "fetched_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
WITH parsed AS (
  SELECT
    CASE WHEN quote.key ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN quote.key::uuid END AS ipo_id,
    quote.value,
    log.created_at AS fetched_at,
    CASE WHEN quote.value->>'lastUpdated' ~ '^\d{4}-\d{2}-\d{2}T' THEN (quote.value->>'lastUpdated')::timestamptz ELSE log.created_at END AS last_updated,
    NULLIF(regexp_replace(quote.value->>'ltp', '[^0-9.-]', '', 'g'), '')::numeric AS ltp,
    NULLIF(regexp_replace(quote.value->>'change', '[^0-9.-]', '', 'g'), '')::numeric AS price_change,
    NULLIF(regexp_replace(quote.value->>'changePercent', '[^0-9.-]', '', 'g'), '')::numeric AS change_percent,
    NULLIF(regexp_replace(quote.value->>'previousClose', '[^0-9.-]', '', 'g'), '')::numeric AS previous_close,
    NULLIF(regexp_replace(quote.value->>'volume', '[^0-9.-]', '', 'g'), '')::numeric AS volume
  FROM "ingestion_logs" AS log
  CROSS JOIN LATERAL jsonb_each(CASE WHEN jsonb_typeof(log.details) = 'object' THEN log.details ELSE '{}'::jsonb END) AS quote(key, value)
  WHERE log.status = 'MARKET_QUOTES'
), latest AS (
  SELECT DISTINCT ON (ipo_id) *
  FROM parsed
  WHERE ipo_id IS NOT NULL AND ltp IS NOT NULL AND ltp > 0
  ORDER BY ipo_id, last_updated DESC, fetched_at DESC
)
INSERT INTO "ipo_market_quotes" (ipo_id, source, ltp, "change", change_percent, previous_close, volume, last_updated, fetched_at)
SELECT ipo_id, value->>'source', ltp, price_change, change_percent, previous_close, volume, last_updated, fetched_at
FROM latest
ON CONFLICT (ipo_id) DO UPDATE SET
  source = EXCLUDED.source,
  ltp = EXCLUDED.ltp,
  "change" = EXCLUDED."change",
  change_percent = EXCLUDED.change_percent,
  previous_close = EXCLUDED.previous_close,
  volume = EXCLUDED.volume,
  last_updated = EXCLUDED.last_updated,
  fetched_at = EXCLUDED.fetched_at
WHERE EXCLUDED.last_updated >= "ipo_market_quotes".last_updated;
--> statement-breakpoint
WITH latest_guru_rumor AS (
  SELECT DISTINCT ON (g.ipo_id) g.ipo_id, g.gmp_amount, g.source_timestamp
  FROM "ipo_gmp_history" AS g
  JOIN "data_sources" AS source ON source.id = g.data_source_id AND source.provider_name = 'ipo_guru'
  JOIN "ipos" AS i ON i.id = g.ipo_id
  LEFT JOIN "ipo_dates" AS dates ON dates.ipo_id = i.id
  WHERE (i.status IN ('CLOSED', 'LISTED')
      OR dates.offer_end_date < (now() AT TIME ZONE 'Asia/Kolkata')::date
      OR dates.listing_date <= (now() AT TIME ZONE 'Asia/Kolkata')::date)
    AND (dates.listing_date IS NULL OR g.source_timestamp < ((dates.listing_date::text || ' 09:00:00+05:30')::timestamptz))
  ORDER BY g.ipo_id, g.source_timestamp DESC, g.fetched_timestamp DESC
)
UPDATE "ipos" AS i
SET last_pre_listing_rumor = latest.gmp_amount,
    last_pre_listing_rumor_at = latest.source_timestamp
FROM latest_guru_rumor AS latest
WHERE i.id = latest.ipo_id AND i.last_pre_listing_rumor IS NULL;
--> statement-breakpoint
DELETE FROM "ipo_gmp_history" AS g
WHERE NOT EXISTS (
  SELECT 1 FROM "data_sources" AS source
  WHERE source.id = g.data_source_id AND source.provider_name = 'ipo_guru'
);
--> statement-breakpoint
WITH best_dates AS (
  SELECT DISTINCT ON (ipo_id) id, ipo_id
  FROM "ipo_dates"
  ORDER BY ipo_id, updated_at DESC, id DESC
)
UPDATE "ipo_dates" AS keep
SET offer_start_date = COALESCE(keep.offer_start_date, (SELECT d.offer_start_date FROM "ipo_dates" d WHERE d.ipo_id = keep.ipo_id AND d.offer_start_date IS NOT NULL ORDER BY d.updated_at DESC, d.id DESC LIMIT 1)),
    offer_end_date = COALESCE(keep.offer_end_date, (SELECT d.offer_end_date FROM "ipo_dates" d WHERE d.ipo_id = keep.ipo_id AND d.offer_end_date IS NOT NULL ORDER BY d.updated_at DESC, d.id DESC LIMIT 1)),
    allotment_date = COALESCE(keep.allotment_date, (SELECT d.allotment_date FROM "ipo_dates" d WHERE d.ipo_id = keep.ipo_id AND d.allotment_date IS NOT NULL ORDER BY d.updated_at DESC, d.id DESC LIMIT 1)),
    unblocking_date = COALESCE(keep.unblocking_date, (SELECT d.unblocking_date FROM "ipo_dates" d WHERE d.ipo_id = keep.ipo_id AND d.unblocking_date IS NOT NULL ORDER BY d.updated_at DESC, d.id DESC LIMIT 1)),
    credit_to_demat_date = COALESCE(keep.credit_to_demat_date, (SELECT d.credit_to_demat_date FROM "ipo_dates" d WHERE d.ipo_id = keep.ipo_id AND d.credit_to_demat_date IS NOT NULL ORDER BY d.updated_at DESC, d.id DESC LIMIT 1)),
    listing_date = COALESCE(keep.listing_date, (SELECT d.listing_date FROM "ipo_dates" d WHERE d.ipo_id = keep.ipo_id AND d.listing_date IS NOT NULL ORDER BY d.updated_at DESC, d.id DESC LIMIT 1))
FROM best_dates
WHERE keep.id = best_dates.id;
--> statement-breakpoint
WITH ranked AS (
  SELECT id, row_number() OVER (PARTITION BY ipo_id ORDER BY updated_at DESC, id DESC) AS position
  FROM "ipo_dates"
)
DELETE FROM "ipo_dates" AS d USING ranked WHERE d.id = ranked.id AND ranked.position > 1;
--> statement-breakpoint
WITH best_subscription AS (
  SELECT DISTINCT ON (ipo_id) id, ipo_id
  FROM "ipo_subscription_history"
  ORDER BY ipo_id, snapshot_timestamp DESC, fetched_timestamp DESC, id DESC
)
UPDATE "ipo_subscription_history" AS keep
SET qib_subscription = COALESCE(keep.qib_subscription, (SELECT row.qib_subscription FROM "ipo_subscription_history" row WHERE row.ipo_id = keep.ipo_id AND row.qib_subscription IS NOT NULL ORDER BY row.snapshot_timestamp DESC, row.fetched_timestamp DESC LIMIT 1)),
    nii_subscription = COALESCE(keep.nii_subscription, (SELECT row.nii_subscription FROM "ipo_subscription_history" row WHERE row.ipo_id = keep.ipo_id AND row.nii_subscription IS NOT NULL ORDER BY row.snapshot_timestamp DESC, row.fetched_timestamp DESC LIMIT 1)),
    b_nii_subscription = COALESCE(keep.b_nii_subscription, (SELECT row.b_nii_subscription FROM "ipo_subscription_history" row WHERE row.ipo_id = keep.ipo_id AND row.b_nii_subscription IS NOT NULL ORDER BY row.snapshot_timestamp DESC, row.fetched_timestamp DESC LIMIT 1)),
    s_nii_subscription = COALESCE(keep.s_nii_subscription, (SELECT row.s_nii_subscription FROM "ipo_subscription_history" row WHERE row.ipo_id = keep.ipo_id AND row.s_nii_subscription IS NOT NULL ORDER BY row.snapshot_timestamp DESC, row.fetched_timestamp DESC LIMIT 1)),
    retail_subscription = COALESCE(keep.retail_subscription, (SELECT row.retail_subscription FROM "ipo_subscription_history" row WHERE row.ipo_id = keep.ipo_id AND row.retail_subscription IS NOT NULL ORDER BY row.snapshot_timestamp DESC, row.fetched_timestamp DESC LIMIT 1)),
    employee_subscription = COALESCE(keep.employee_subscription, (SELECT row.employee_subscription FROM "ipo_subscription_history" row WHERE row.ipo_id = keep.ipo_id AND row.employee_subscription IS NOT NULL ORDER BY row.snapshot_timestamp DESC, row.fetched_timestamp DESC LIMIT 1)),
    shareholder_subscription = COALESCE(keep.shareholder_subscription, (SELECT row.shareholder_subscription FROM "ipo_subscription_history" row WHERE row.ipo_id = keep.ipo_id AND row.shareholder_subscription IS NOT NULL ORDER BY row.snapshot_timestamp DESC, row.fetched_timestamp DESC LIMIT 1)),
    shares_offered = COALESCE(keep.shares_offered, (SELECT row.shares_offered FROM "ipo_subscription_history" row WHERE row.ipo_id = keep.ipo_id AND row.shares_offered IS NOT NULL ORDER BY row.snapshot_timestamp DESC, row.fetched_timestamp DESC LIMIT 1)),
    shares_bid = COALESCE(keep.shares_bid, (SELECT row.shares_bid FROM "ipo_subscription_history" row WHERE row.ipo_id = keep.ipo_id AND row.shares_bid IS NOT NULL ORDER BY row.snapshot_timestamp DESC, row.fetched_timestamp DESC LIMIT 1))
FROM best_subscription
WHERE keep.id = best_subscription.id;
--> statement-breakpoint
WITH ranked AS (
  SELECT id, row_number() OVER (PARTITION BY ipo_id ORDER BY snapshot_timestamp DESC, fetched_timestamp DESC, id DESC) AS position
  FROM "ipo_subscription_history"
)
DELETE FROM "ipo_subscription_history" AS s USING ranked WHERE s.id = ranked.id AND ranked.position > 1;
--> statement-breakpoint
WITH ranked AS (
  SELECT id, ipo_id, source_timestamp,
         row_number() OVER (PARTITION BY ipo_id ORDER BY source_timestamp DESC, fetched_timestamp DESC, id DESC) AS position
  FROM "ipo_gmp_history"
)
DELETE FROM "ipo_gmp_history" AS g
USING ranked
LEFT JOIN "ipo_dates" AS dates ON dates.ipo_id = ranked.ipo_id
JOIN "ipos" AS i ON i.id = ranked.ipo_id
WHERE g.id = ranked.id
  AND (ranked.position > 1
    OR i.status IN ('CLOSED', 'LISTED')
    OR dates.offer_end_date < (now() AT TIME ZONE 'Asia/Kolkata')::date
    OR dates.listing_date <= (now() AT TIME ZONE 'Asia/Kolkata')::date);
--> statement-breakpoint
UPDATE "ipos"
SET logo_url = NULL, logo_source = NULL, logo_fetched_at = NULL, logo_attempted_at = NULL, logo_status = NULL
WHERE logo_source IS DISTINCT FROM 'brandfetch-cloudinary';
--> statement-breakpoint
DELETE FROM "ingestion_logs" WHERE status = 'MARKET_QUOTES';
--> statement-breakpoint
DELETE FROM "ipos" AS i
USING "ipo_dates" AS dates
WHERE dates.ipo_id = i.id
  AND dates.listing_date <= ((now() AT TIME ZONE 'Asia/Kolkata')::date - 15);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_ipos_active_isin" ON "ipos" (upper("isin")) WHERE "isin" ~* '^[A-Z]{2}[A-Z0-9]{9}[0-9]$' AND "is_archived" = false;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_ipos_active_symbol" ON "ipos" (upper(btrim("symbol"))) WHERE "symbol" IS NOT NULL AND btrim("symbol") <> '' AND upper(btrim("symbol")) NOT IN ('UNKNOWN', 'TBD', 'N/A', 'NA') AND "is_archived" = false;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_ipo_dates_ipo_id" ON "ipo_dates" ("ipo_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_ipo_gmp_history_ipo_id" ON "ipo_gmp_history" ("ipo_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_ipo_subscription_history_ipo_id" ON "ipo_subscription_history" ("ipo_id");
