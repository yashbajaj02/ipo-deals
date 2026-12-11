# Neon IPO field and logo audit — 11 Dec 2026 IST

Scope: all non-archived rows currently in Neon. This is a database snapshot, not a provider refresh. The public API currently returns 32 IPOs; Neon has 40 non-archived rows (25 UPCOMING/OPEN/CLOSED and 15 LISTED).

Stored lifecycle rows: {"UPCOMING":9,"OPEN":3,"CLOSED":13,"LISTED":15}.
Missing field counts: Issue Size 16; Face Value 36; Fresh Issue 36; OFS 36; Exchange 36; Registrar 36; Allotment 19; Refund 19; Listing 12.
Later paged IPO Alerts syncs saved Aditya Creative Ornaments (SME) at 1.40x, InCred Holdings at 1.91x, Veritas Finance at 0.56x, Oravel Stays at 0.33x, and Social Worth at 0.13x. Atomberg still had no verified snapshot at the last check. The provider supplied overall multiples but no category breakdown in these responses. A subsequent one-time static sync processed 33 IndianAPI rows and 1 IPO Alerts row; it did not fill Gujarat Victory Forgings' missing offer particulars.

| IPO | Stored status | Missing static fields / research | Logo | Subscription rows |
|---|---|---|---|---:|
| Arohan Financial | UPCOMING | Issue Size, Face Value, Fresh Issue, OFS, Exchange, Registrar, Allotment, Refund, Listing, AI research | missing | 0 |
| Bajaj Energy | UPCOMING | Issue Size, Face Value, Fresh Issue, OFS, Exchange, Registrar, Allotment, Refund, Listing, AI research | missing | 0 |
| Droom | UPCOMING | Issue Size, Face Value, Fresh Issue, OFS, Exchange, Registrar, Allotment, Refund, Listing, AI research | missing | 0 |
| FabIndia | UPCOMING | Issue Size, Face Value, Fresh Issue, OFS, Exchange, Registrar, Allotment, Refund, Listing, AI research | missing | 0 |
| Marri Retail | UPCOMING | Issue Size, Face Value, Fresh Issue, OFS, Exchange, Registrar, Allotment, Refund, Listing, AI research | missing | 0 |
| PhonePe | UPCOMING | Issue Size, Face Value, Fresh Issue, OFS, Exchange, Registrar, Allotment, Refund, Listing, AI research | missing | 0 |
| Svatantra Microfin | UPCOMING | Issue Size, Face Value, Fresh Issue, OFS, Exchange, Registrar, Allotment, Refund, Listing, AI research | missing | 0 |
| Swiggy Limited | UPCOMING | Face Value, Fresh Issue, OFS, Exchange, Registrar, Allotment, Refund, Listing, AI research | missing | 0 |
| boAt | UPCOMING | Issue Size, Face Value, Fresh Issue, OFS, Exchange, Registrar, Allotment, Refund, Listing, AI research | missing | 0 |
| Aditya Creative Ornaments Limited | OPEN | Face Value, Fresh Issue, OFS, Exchange, Registrar, AI research | missing | 1 |
| Atomberg Technologies | OPEN | AI research | brandfetch-cloudinary (verified) | 0 |
| Oravel Stays | OPEN | AI research | brandfetch-cloudinary (verified) | 0 |
| Cloud Interiors | CLOSED | Issue Size, Face Value, Fresh Issue, OFS, Exchange, Registrar, Allotment, Refund, AI research | missing | 0 |
| Grace Cancer Foundation - ZCZP | CLOSED | Face Value, Fresh Issue, OFS, Exchange, Registrar, Allotment, Refund, Listing, AI research | missing | 0 |
| Gujarat Victory Forgings | CLOSED | Face Value, Fresh Issue, OFS, Exchange, Registrar | brandfetch-cloudinary (verified) | 0 |
| InCred Holdings Limited | CLOSED | AI research | brandfetch-cloudinary (verified) | 0 |
| Jindal Supreme | CLOSED | Face Value, Fresh Issue, OFS, Exchange, Registrar, Allotment, Refund, Listing, AI research | missing | 0 |
| Mehta Hitech Industries | CLOSED | Face Value, Fresh Issue, OFS, Exchange, Registrar | brandfetch-cloudinary (verified) | 0 |
| Milestone Gears | CLOSED | Face Value, Fresh Issue, OFS, Exchange, Registrar, AI research | brandfetch-cloudinary (verified) | 0 |
| Mother Agri Food | CLOSED | Issue Size, Face Value, Fresh Issue, OFS, Exchange, Registrar, Allotment, Refund, AI research | missing | 0 |
| SMC Global Securities Limited | CLOSED | Issue Size, Face Value, Fresh Issue, OFS, Exchange, Registrar, Allotment, Refund, Listing, AI research | missing | 0 |
| Shreyas Fabtech | CLOSED | Face Value, Fresh Issue, OFS, Exchange, Registrar, AI research | brandfetch-cloudinary (verified) | 0 |
| Sobo Films Holding | CLOSED | Issue Size, Face Value, Fresh Issue, OFS, Exchange, Registrar, Allotment, Refund, AI research | missing | 0 |
| Veritas Finance | CLOSED | AI research | brandfetch-cloudinary (verified) | 0 |
| Yogiraj Powertech | CLOSED | Issue Size, Face Value, Fresh Issue, OFS, Exchange, Registrar, Allotment, Refund, AI research | missing | 0 |
| A J Packaging | LISTED | Face Value, Fresh Issue, OFS, Exchange, Registrar | missing | 0 |
| Airpro Technology | LISTED | Face Value, Fresh Issue, OFS, Exchange, Registrar, AI research | missing | 0 |
| Encube Ethicals | LISTED | Face Value, Fresh Issue, OFS, Exchange, Registrar, AI research | missing | 0 |
| Foodlink F&B Holdings | LISTED | Face Value, Fresh Issue, OFS, Exchange, Registrar, AI research | missing | 0 |
| Integris Medtech | LISTED | Issue Size, Face Value, Fresh Issue, OFS, Exchange, Registrar, Allotment, Refund, AI research | missing | 0 |
| Mahanadi Coalfields | LISTED | Face Value, Fresh Issue, OFS, Exchange, Registrar, AI research | missing | 0 |
| Matangi Rubber | LISTED | Issue Size, Face Value, Fresh Issue, OFS, Exchange, Registrar, Allotment, Refund, AI research | missing | 0 |
| Monomark Engineering | LISTED | Face Value, Fresh Issue, OFS, Exchange, Registrar, AI research | missing | 0 |
| Shree Balajee Tapes & Packaging | LISTED | Issue Size, Face Value, Fresh Issue, OFS, Exchange, Registrar, Allotment, Refund, AI research | missing | 0 |
| Shree Siddhivinayak Greentech | LISTED | Face Value, Fresh Issue, OFS, Exchange, Registrar, AI research | missing | 0 |
| Swara Baby Products | LISTED | Face Value, Fresh Issue, OFS, Exchange, Registrar, AI research | missing | 0 |
| TMC Transformers | LISTED | Face Value, Fresh Issue, OFS, Exchange, Registrar, AI research | missing | 0 |
| Travelstack Tech | LISTED | Face Value, Fresh Issue, OFS, Exchange, Registrar, AI research | missing | 0 |
| Vishwas Refoils Consumer | LISTED | Face Value, Fresh Issue, OFS, Exchange, Registrar | missing | 0 |
| Watrana Rentals | LISTED | Face Value, Fresh Issue, OFS, Exchange, Registrar, AI research | missing | 0 |

## Stored logo URL checks

Public Cloudinary image HEAD requests were performed; `200` means the URL responds, not that the image was visually compared to the issuer mark.
- Atomberg Technologies: 200 (image/svg+xml)
- Oravel Stays: 200 (image/png)
- Gujarat Victory Forgings: 200 (image/png)
- InCred Holdings Limited: 200 (image/svg+xml)
- Mehta Hitech Industries: 200 (image/jpeg)
- Milestone Gears: 200 (image/jpeg)
- Shreyas Fabtech: 200 (image/svg+xml)
- Veritas Finance: 200 (image/jpeg)
