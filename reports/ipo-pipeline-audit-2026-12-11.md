# IPO pipeline audit — 2026-12-11 IST

Read-only Neon queries were used for this report. One authorized static backfill ran earlier today through the app; no provider calls were made by this audit itself.

## Current Neon snapshot

- Active rows: **40** (UPCOMING/MAINBOARD: 9, OPEN/MAINBOARD: 2, OPEN/SME: 1, CLOSED/MAINBOARD: 8, CLOSED/SME: 5, LISTED/MAINBOARD: 9, LISTED/SME: 6).
- Latest recorded CRON_TICK: **11/12/2026, 19:15:15 IST**, research cron `5,15,25,35,45,55 1-13 * * *`.
- Stored live rumor rows for active OPEN/UPCOMING IPOs: **0**. Stored subscription snapshots for active OPEN IPOs: **0**.

## Provider dispatches today

Counts are actual logged outbound dispatches, including failures. App caps are current code configuration.

| Provider | Calls | App cap/day | Latest dispatch (IST) |
|---|---:|---:|---|
| ipo_guru | 18 | 10 | 11/12/2026, 08:30:14 |
| ipo_alerts | 4 | 25 | 11/12/2026, 18:53:21 |
| indian_api | 2 | 16 | 11/12/2026, 18:53:04 |
| ipogmp247 | 0 | 50 | — |
| gemini | 3 | 65 | 11/12/2026, 17:35:16 |
| groq | 2 | 65 | 11/12/2026, 17:29:44 |
| brandfetch | 11 | 20 | 11/12/2026, 18:45:18 |
| cloudinary | 7 | 20 | 11/12/2026, 10:11:42 |

IPO Guru logged **18** calls under the old deployed limit; **11** were explicit HTTP 429 responses and the remaining seven have no persisted HTTP outcome, so success cannot be confirmed. Current source gates the key at 10/day and 65 seconds between dispatches. The 20:00 and 22:00 IST slots remain blocked by today's already-exhausted counter; the counter resets at 00:00 IST, and that slot is the first new-day run. The 06:00 IST slot is also scheduled. The earlier 10:35/10:45 research scheduler slots map correctly; no dispatch at those slots was due to provider errors/lockout, not a cron-string mismatch.

## Cron audit log today

| Mode | Status | Count | First (IST) | Latest (IST) |
|---|---|---:|---|---|
| gmp | CRON_FAILED | 4 | 11/12/2026, 12:00:57 | 11/12/2026, 18:00:59 |
| gmp | CRON_STARTED | 4 | 11/12/2026, 12:00:55 | 11/12/2026, 18:00:55 |
| research | CRON_COMPLETED | 40 | 11/12/2026, 11:15:16 | 11/12/2026, 19:05:17 |
| research | CRON_FAILED | 9 | 11/12/2026, 17:35:17 | 11/12/2026, 19:15:18 |
| research | CRON_STARTED | 49 | 11/12/2026, 11:15:15 | 11/12/2026, 19:15:15 |
| research | CRON_TICK | 4 | 11/12/2026, 18:45:14 | 11/12/2026, 19:15:15 |

Worker deployment: **bc342d6d-3b11-4f7a-a8a1-8b38b23d9c75** on `https://app.ipodeals.workers.dev`, with five cron bindings. The deployed `scheduled()` handler calls `ctx.waitUntil` and writes `CRON_TICK` before routing. A tick proves the trigger fired; failed worker logs mean the provider operation did not complete.

No `CRON_STARTED`/`CRON_COMPLETED`/`CRON_FAILED` records for `cmp`, `subscription`, or `listing` exist today. The 09:30 CMP, 10:00 subscription, and 10:15 listing-day slots therefore cannot be confirmed from today's Neon audit. Their bindings are present in the current deployment; the next eligible weekday runs will provide the first auditable confirmation. Research had 49 starts, 40 completed runs, and nine failures. The first post-deploy tick at 19:15 IST is recorded; the run failed because Groq's daily/rate quota was unavailable for FabIndia, so it generated no research and deferred 35 candidates. This confirms Cloudflare is triggering the new deployment while source-provider health remains a blocker for research content.

| UTC cron binding in `wrangler.jsonc` | Intended IST schedule / route |
|---|---|
| `0 1 * * *` | 06:30 daily static catalog/backfill |
| `5,15,25,35,45,55 1-13 * * *` | Research every 10 minutes, 06:45–19:25; 06:35 is a no-op |
| `30 0,2,4,6,8,10,12,14,16,18 * * *` | Rumors every 2 hours, 06:00–00:00 |
| `35 18 * * *` | 00:05 daily lifecycle |
| `0,30,45 4,6,8,10,12 * * 1-5` | Weekday combined work: CMP at 09:30/11:30/13:30/15:30; listing check at 10:15; subscription at 10:00/12:00/14:00/16:00/18:00; unused combinations no-op |

## Active IPO field and logo audit

“Missing” means NULL/blank in Neon. Logo state checks stored URL/source metadata only; no bulk image downloads or visual verification was performed.

| IPO | Board / status | Symbol | Missing static fields or AI | Logo state | Website host |
|---|---|---|---|---|---|
| Arohan Financial | MAINBOARD / UPCOMING | AROHAN | Issue size, Face value, Fresh issue, OFS, Exchange, Registrar, Allotment date, Refund date, Listing date, AI research | Missing (initials shown) | — |
| Bajaj Energy | MAINBOARD / UPCOMING | BAJAJENER | Issue size, Face value, Fresh issue, OFS, Exchange, Registrar, Allotment date, Refund date, Listing date, AI research | Missing (initials shown) | — |
| Droom | MAINBOARD / UPCOMING | DROOM | Issue size, Face value, Fresh issue, OFS, Exchange, Registrar, Allotment date, Refund date, Listing date, AI research | Missing (initials shown) | — |
| FabIndia | MAINBOARD / UPCOMING | FABINDIA | Issue size, Face value, Fresh issue, OFS, Exchange, Registrar, Allotment date, Refund date, Listing date, AI research | Missing (initials shown) | — |
| Marri Retail | MAINBOARD / UPCOMING | MARRI | Issue size, Face value, Fresh issue, OFS, Exchange, Registrar, Allotment date, Refund date, Listing date, AI research | Missing (initials shown) | — |
| PhonePe | MAINBOARD / UPCOMING | PH123 | Issue size, Face value, Fresh issue, OFS, Exchange, Registrar, Allotment date, Refund date, Listing date, AI research | Missing (initials shown) | — |
| Svatantra Microfin | MAINBOARD / UPCOMING | SVAT | Issue size, Face value, Fresh issue, OFS, Exchange, Registrar, Allotment date, Refund date, Listing date, AI research | Missing (initials shown) | — |
| Swiggy Limited | MAINBOARD / UPCOMING | SWIGGY-L | Face value, Fresh issue, OFS, Exchange, Registrar, Allotment date, Refund date, Listing date, AI research | Missing (initials shown) | — |
| boAt | MAINBOARD / UPCOMING | BOAT | Issue size, Face value, Fresh issue, OFS, Exchange, Registrar, Allotment date, Refund date, Listing date, AI research | Missing (initials shown) | — |
| Atomberg Technologies | MAINBOARD / OPEN | ATOMBERG | AI research | Cloudinary hosted (verified) | atomberg.com |
| Oravel Stays | MAINBOARD / OPEN | ORAVEL | AI research | Cloudinary hosted (verified) | prismlife.com |
| Aditya Creative Ornaments Limited | SME / OPEN | ACOL | Face value, Fresh issue, OFS, Exchange, Registrar, AI research | Missing (initials shown) | adityaco.in |
| Grace Cancer Foundation - ZCZP | MAINBOARD / CLOSED | GCFZCZP | Face value, Fresh issue, OFS, Exchange, Registrar, Allotment date, Refund date, Listing date, AI research | Missing (initials shown) | — |
| Gujarat Victory Forgings | MAINBOARD / CLOSED | GUJVICTORY | Face value, Fresh issue, OFS, Exchange, Registrar | Cloudinary hosted (verified) | gvfpl.com |
| InCred Holdings Limited | MAINBOARD / CLOSED | INCRDFIN | AI research | Missing (initials shown) | incredholdings.com |
| Jindal Supreme | MAINBOARD / CLOSED | JINDAL | Face value, Fresh issue, OFS, Exchange, Registrar, Allotment date, Refund date, Listing date, AI research | Missing (initials shown) | — |
| Mehta Hitech Industries | MAINBOARD / CLOSED | MEHTAHITEC | Face value, Fresh issue, OFS, Exchange, Registrar | Cloudinary hosted (verified) | mehtaindia.com |
| Milestone Gears | MAINBOARD / CLOSED | MILEGEARS | Face value, Fresh issue, OFS, Exchange, Registrar, AI research | Cloudinary hosted (verified) | milestonegroup.co.in |
| SMC Global Securities Limited | MAINBOARD / CLOSED | SMCG04 | Issue size, Face value, Fresh issue, OFS, Exchange, Registrar, Allotment date, Refund date, Listing date, AI research | Missing (initials shown) | — |
| Veritas Finance | MAINBOARD / CLOSED | VERITASFIN | AI research | Cloudinary hosted (verified) | veritasfin.in |
| Cloud Interiors | SME / CLOSED | CLOUD | Issue size, Face value, Fresh issue, OFS, Exchange, Registrar, Allotment date, Refund date, AI research | Missing (initials shown) | cloudinteriors.in |
| Mother Agri Food | SME / CLOSED | MOTHERAGRI | Issue size, Face value, Fresh issue, OFS, Exchange, Registrar, Allotment date, Refund date, AI research | Missing (initials shown) | motheragrifood.com |
| Shreyas Fabtech | SME / CLOSED | SFABTECH | Face value, Fresh issue, OFS, Exchange, Registrar, AI research | Cloudinary hosted (verified) | shreyas.biz |
| Sobo Films Holding | SME / CLOSED | SOBO | Issue size, Face value, Fresh issue, OFS, Exchange, Registrar, Allotment date, Refund date, AI research | Missing (initials shown) | — |
| Yogiraj Powertech | SME / CLOSED | YOGIRAJ | Issue size, Face value, Fresh issue, OFS, Exchange, Registrar, Allotment date, Refund date, AI research | Missing (initials shown) | — |
| Encube Ethicals | MAINBOARD / LISTED | ENCUBE | Face value, Fresh issue, OFS, Exchange, Registrar, AI research | Missing (initials shown) | — |
| Foodlink F&B Holdings | MAINBOARD / LISTED | FOODLINK | Face value, Fresh issue, OFS, Exchange, Registrar, AI research | Missing (initials shown) | — |
| Integris Medtech | MAINBOARD / LISTED | INTEGRIS | Issue size, Face value, Fresh issue, OFS, Exchange, Registrar, Allotment date, Refund date, AI research | Missing (initials shown) | — |
| Mahanadi Coalfields | MAINBOARD / LISTED | MAHACOAL | Face value, Fresh issue, OFS, Exchange, Registrar, AI research | Missing (initials shown) | — |
| Matangi Rubber | MAINBOARD / LISTED | MATANGI | Issue size, Face value, Fresh issue, OFS, Exchange, Registrar, Allotment date, Refund date, AI research | Missing (initials shown) | — |
| Monomark Engineering | MAINBOARD / LISTED | MONOMARK | Face value, Fresh issue, OFS, Exchange, Registrar, AI research | Missing (initials shown) | — |
| Swara Baby Products | MAINBOARD / LISTED | SWARA | Face value, Fresh issue, OFS, Exchange, Registrar, AI research | Missing (initials shown) | — |
| TMC Transformers | MAINBOARD / LISTED | TMCINDIA | Face value, Fresh issue, OFS, Exchange, Registrar, AI research | Missing (initials shown) | — |
| Travelstack Tech | MAINBOARD / LISTED | TRAVELPLUS | Face value, Fresh issue, OFS, Exchange, Registrar, AI research | Missing (initials shown) | — |
| A J Packaging | SME / LISTED | AJPACK | Face value, Fresh issue, OFS, Exchange, Registrar | Missing (initials shown) | — |
| Airpro Technology | SME / LISTED | AIRPRO | Face value, Fresh issue, OFS, Exchange, Registrar, AI research | Missing (initials shown) | — |
| Shree Balajee Tapes & Packaging | SME / LISTED | SBTAPES | Issue size, Face value, Fresh issue, OFS, Exchange, Registrar, Allotment date, Refund date, AI research | Missing (initials shown) | — |
| Shree Siddhivinayak Greentech | SME / LISTED | SHREESIDHI | Face value, Fresh issue, OFS, Exchange, Registrar, AI research | Missing (initials shown) | — |
| Vishwas Refoils Consumer | SME / LISTED | VRCL | Face value, Fresh issue, OFS, Exchange, Registrar | Missing (initials shown) | — |
| Watrana Rentals | SME / LISTED | WATRANA | Face value, Fresh issue, OFS, Exchange, Registrar, AI research | Missing (initials shown) | — |

## Root causes and fixes

- **Cron matching:** configured UTC cron expressions map to the intended IST time slots, including 10:35/10:45 research slots. Absence of provider dispatches after 10:18 was caused by provider locks/errors, not unmatched cron strings.
- **Rumors:** active IPO rumor history is empty. The old 18 Guru calls include 11 explicit 429s, with seven unverified outcomes; no valid live snapshot was persisted for the four named companies, so the app correctly shows a dash. The `gmp` route uses IPO Guru only; IPOGMP247 is configured as a basic catalog fallback, not a GMP fallback. The new 10/day/65-second quota gate stops further over-limit dispatches.
- **Subscriptions:** there are no active OPEN subscription snapshots. IPO Alerts emitted no normalized subscription records in prior results, so UI shows awaiting feed/dash; next configured subscription run is the next scheduled 10:00 IST slot.
- **Static backfill:** the one-time backfill today processed 33 IndianAPI IPO rows and one IPO Alerts row; both providers persisted successfully. InCred, Veritas, Atomberg, and Oravel have their static issue particulars and dates populated. Static fields are cached and not polled hourly.
- **InCred duplicate:** NSE identifies the live IPO ticker as **INCRDFIN** ([NSE issue information](https://www.nseindia.com/market-data/issue-information?series=Equity&symbol=INCRDFIN&type=Active)); the issuer RHP identifies InCred Holdings Limited and its official host ([issuer RHP](https://www.incredholdings.com/doc/Investor%20Relation/Others/InCred%20Holdings%20Limited%20-%20Red%20Herring%20Prospectus.pdf)). Neon had a complete row with erroneous symbol INCR and a newer partial INCRDFIN row. The partial row is now archived (retained) and the complete canonical row uses INCRDFIN, CLOSED, and its stable slug. The UI derives OPEN through the IPO close date itself, which is why it still appears in the Current tab on Dec 11; it will derive CLOSED after the close date passes.
- **Name/date collision:** ingestion now checks normalized issuer names plus overlapping offer windows. If the name/window matches but canonical symbols or ISINs conflict, it stores the row in staging rather than publishing a duplicate.
- **Logos:** no random fallback is used. A Brandfetch not-found response leaves initials in the UI. Existing Cloudinary URLs are labeled as stored Brandfetch provenance; that metadata does not prove visual match. A previously attempted Brandfetch lookup for Cloud Interiors returned not_found, so no Cloudinary upload occurred.

## Verification

- TypeScript check after identity guard: pass.
- Scheduler tests: previously 16/16 passed; rerun after this identity guard before deployment.
- Earlier worker build/deploy succeeded; rerun build and deploy after this fix, then verify live endpoint and cron bindings.
