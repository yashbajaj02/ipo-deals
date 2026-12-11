# IPO Deals

Indian Mainboard and SME IPO tracker built with Next.js, Drizzle ORM, Neon PostgreSQL, and a Cloudflare Worker. User-facing pages read from Neon; page loads never call external IPO or research providers.

## Provider roles and hard gates

All outbound data-provider requests first reserve a quota entry atomically in Neon. The request is counted before the HTTP call, including failed requests. Provider errors do not trigger an immediate retry.

| Provider | Responsibility | Code-side daily limit | Pacing |
| --- | --- | ---: | --- |
| IPO Guru | Bulk current Rumors quotes from `/gmp` only | 10 | At least 65 seconds |
| IndianAPI | Daily `/ipo` catalog and per-company `/stock?name=` prices | 16 total | Scheduled catalog, listing capture, and rotating CMP |
| IPO Alerts | Open IPO static-field backfill and page-wise subscriptions | 25 | 6 requests/minute |
| IPOGMP247 | Basic catalog fallback only if IndianAPI and IPO Alerts both fail | 50 | No extra pacing |
| Gemini | Source-backed company overview research | 65 | At least 65 seconds |
| Groq | Single-key fallback for Gemini gaps | 65 | At least 65 seconds |
| Brandfetch | Logo lookup by the feed-supplied company website | 20 | At least 65 seconds |
| Cloudinary | Host the verified Brandfetch logo | 20 | At least 65 seconds |

The limits are application-side guards. Confirm provider-side plan limits separately because those can differ by account. `IPO_GURU_KEY` is never used for catalog, subscription, or listing-price data. IPO Alerts' free tier is queried with `status=open&limit=1`; subscription slots page through open issuers rather than issuing a page burst.

## IST Worker schedule

Cloudflare cron expressions are configured in UTC in `wrangler.jsonc`; `workers/schedule.ts` maps them to ingestion modes.

| IST time | Work | External calls |
| --- | --- | --- |
| 06:00, then every 2 hours through 00:00 | Bulk Rumors update for upcoming/open IPOs | IPO Guru `/gmp`, at most 10/day |
| 06:30 | Bulk catalog and missing-field pass | IndianAPI `/ipo`, then IPO Alerts `status=open&page=1&limit=1`; IPOGMP247 only if both fail |
| 06:45, then every 10 minutes through 19:25 | One canonical IPO research attempt and one pending logo attempt per slot | Gemini first, Groq only for an unfilled overview; Brandfetch then Cloudinary for a missing logo |
| 10:00, 12:00, 14:00, 16:00, 18:00 | Open-IPO subscription and missing static-field upsert, using pages 1–5 | IPO Alerts, one page per slot |
| Weekdays 09:30, 11:30, 13:30, 15:30 | Rotate listed IPOs for CMP snapshots | IndianAPI `/stock?name=`; at most 2 IPOs per slot |
| Weekdays 10:15 | Capture a listing-day quote for IPOs listing today | IndianAPI `/stock?name=`; at most 7 IPOs |
| 00:05 daily | Lifecycle transitions, pre-listing Rumors freeze, and 15-day retention cleanup | Database only |

IPO research and logo work are processed one issuer at a time. Successful source-backed research and hosted logos are cached in Neon. An issuer needs a stable ISIN or exchange symbol before it is published.

## Data limits

The free `stock.indianapi.in/ipo` catalog covers basic IPO fields. Richer issue terms, such as face value and the fresh-issue/OFS split, remain blank unless an enabled source returns them. IPO Alerts is queried only for open issues on this plan, so it cannot backfill every historical or upcoming record in one call. The app does not invent values to fill these gaps. The provider documents separate plan-specific API hosts and an expanded IPO API on its Pro host; verify account access before changing the configured base URL.

`/stock?name=` returns the current share quote. The listing price is saved only when the response includes an explicit listing/opening price; a 10:15 current quote is never mislabeled as the IPO's listing price.

## Neon data behavior

- `ipos` stores canonical company/issue fields, source-backed research, logo provenance, current price, and frozen last pre-listing Rumors.
- `ipo_dates` is one latest row per IPO.
- `ipo_gmp_history` holds one latest quote per IPO. Closed/listed IPOs keep their final pre-listing value on `ipos`; live Rumors stop updating after close/listing.
- `ipo_subscription_history` holds one current snapshot per IPO.
- `ipo_market_quotes` holds one current CMP row per listed IPO.
- Invalid provider placeholders such as `-`, empty strings, `Unavailable`, and `N/A` are treated as missing and cannot erase valid saved values.
- Listed IPO rows and dependent data are deleted after the 15-day retention boundary; dependent rows cascade with the IPO.
- Canonical slug, valid ISIN, and exchange symbol constraints prevent multiple active rows for one identifier. Conflicting provider identifiers are rejected instead of merged.

## Local setup

```bash
cp .env.example .env.local
npm install
npm run dev
```

Set provider credentials and the Neon URL in `.env.local`. Keep it out of Git. The server can ingest only if `DATABASE_URL` points to Neon; quota gates fail closed when Neon is unavailable.

## Checks

```bash
npx tsc --noEmit
npm run lint
npm run db:check
npm run db:migrate
node --experimental-strip-types --test workers/schedule.test.ts
git diff --check
```

## Cloudflare Worker deployment

1. Add the secret bindings in the Cloudflare dashboard or with `wrangler secret put`: `DATABASE_URL`, `CRON_SECRET`, `IPO_GURU_KEY`, `IPO_ALERTS_KEY`, `INDIAN_API_KEY`, `IPO_GMP_247`, `GEMINI_API_KEY`, `GROQ_API_KEY`, `BRANDFETCH_API_KEY`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`, `PAN_ENCRYPTION_KEY`, and `GOOGLE_CLIENT_SECRET`.
2. Set non-secret Worker variables in the dashboard or `wrangler.jsonc`: provider base URLs, `CLOUDINARY_CLOUD_NAME`, OAuth client ID/redirect URI, and public app settings. Add `BRANDFETCH_CLIENT_ID` if using the Brandfetch Logo CDN elsewhere; server-side Brand API lookup uses `BRANDFETCH_API_KEY`.
3. Temporarily pause the existing Cloudflare cron triggers so the old Worker cannot write during the schema transition.
4. Apply the Neon migration with `npm run db:migrate` against the production database.
5. Build and deploy the Worker:

```bash
npm run build:worker
npx wrangler deploy
```

6. Resume the configured cron triggers. Verify `GET /api/ingest/trigger` reports current quota usage and the first scheduled run writes `REQUEST_DISPATCHED` plus provider result logs. Do not use a manual sync to bypass the schedule or quota gate.
