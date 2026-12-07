CREATE TABLE IF NOT EXISTS "ipo_staging_records" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "fingerprint" varchar(500) NOT NULL UNIQUE,
  "provider_id" varchar(100) NOT NULL,
  "company_name" varchar(255) NOT NULL,
  "symbol" varchar(50),
  "isin" varchar(20),
  "reason" varchar(255) NOT NULL,
  "payload" jsonb NOT NULL,
  "first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
  "last_seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "idx_ipo_staging_last_seen" ON "ipo_staging_records" ("last_seen_at");
ALTER TABLE "ipos" ADD COLUMN IF NOT EXISTS "source_metadata" jsonb DEFAULT '{}'::jsonb NOT NULL;
UPDATE "ipos" SET "is_archived" = true
WHERE ("isin" IS NULL OR "isin" = '')
  AND ("symbol" IS NULL OR upper("symbol") IN ('', 'UNKNOWN', 'TBD', 'N/A', 'NA'));
