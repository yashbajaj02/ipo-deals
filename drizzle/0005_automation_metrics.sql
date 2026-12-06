ALTER TABLE "ipos" ADD COLUMN IF NOT EXISTS "is_archived" boolean DEFAULT false NOT NULL;
ALTER TABLE "ipos" ADD COLUMN IF NOT EXISTS "current_market_price" numeric(10,2);
ALTER TABLE "ipos" ADD COLUMN IF NOT EXISTS "current_gain_pct" numeric(6,2);
ALTER TABLE "ipos" ADD COLUMN IF NOT EXISTS "listing_gain_pct" numeric(6,2);
ALTER TABLE "ipo_subscription_history" ADD COLUMN IF NOT EXISTS "shares_offered" integer;
ALTER TABLE "ipo_subscription_history" ADD COLUMN IF NOT EXISTS "shares_bid" integer;
