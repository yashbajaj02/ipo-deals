ALTER TABLE "ipos" ADD COLUMN IF NOT EXISTS "logo_source" varchar(50);
ALTER TABLE "ipos" ADD COLUMN IF NOT EXISTS "logo_fetched_at" timestamptz;
