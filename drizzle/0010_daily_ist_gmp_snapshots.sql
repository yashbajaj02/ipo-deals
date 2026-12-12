ALTER TABLE "ipo_gmp_history" ADD COLUMN IF NOT EXISTS "snapshot_date_ist" date;
--> statement-breakpoint
UPDATE "ipo_gmp_history"
SET "snapshot_date_ist" = ("source_timestamp" AT TIME ZONE 'Asia/Kolkata')::date
WHERE "snapshot_date_ist" IS NULL;
--> statement-breakpoint
ALTER TABLE "ipo_gmp_history" ALTER COLUMN "snapshot_date_ist" SET NOT NULL;
--> statement-breakpoint
DROP INDEX IF EXISTS "uq_ipo_gmp_history_ipo_id";
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_ipo_gmp_history_ipo_date"
ON "ipo_gmp_history" ("ipo_id", "snapshot_date_ist");
