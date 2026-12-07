INSERT INTO "ipo_staging_records" ("fingerprint", "provider_id", "company_name", "symbol", "isin", "reason", "payload")
SELECT
  lower(trim(coalesce("isin", '') || '|' || coalesce("symbol", '') || '|' || "company_name" || '|' || "slug")),
  'legacy-backfill',
  "company_name",
  "symbol",
  "isin",
  'Legacy record missing canonical ISIN or exchange symbol',
  jsonb_build_object('slug', "slug", 'companyName', "company_name", 'symbol', "symbol", 'isin', "isin", 'category', "category", 'status', "status")
FROM "ipos"
WHERE ("isin" IS NULL OR "isin" = '')
  AND ("symbol" IS NULL OR upper("symbol") IN ('', 'UNKNOWN', 'TBD', 'N/A', 'NA'))
ON CONFLICT ("fingerprint") DO NOTHING;
