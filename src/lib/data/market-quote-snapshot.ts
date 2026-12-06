import { sql } from 'drizzle-orm';
import { db } from '@/db';
import { ingestionLogs, ipos, ipoDates, ipoListingResults } from '@/db/schema';
import { eq } from 'drizzle-orm';
import type { IpoItem, IpoMarketQuote } from '@/types/ipo';

const snapshotStatus = 'MARKET_QUOTES';

export async function readMarketQuoteSnapshot(items: IpoItem[]): Promise<void> {
  if (!items.length) return;

  try {
    const ids = new Set(items.map((item) => item.id));
    const { rows } = await db.execute<{ id: string; quote: IpoMarketQuote }>(sql`
      SELECT DISTINCT ON (quotes.id) quotes.id, quotes.quote
      FROM ${ingestionLogs}
      CROSS JOIN LATERAL jsonb_each(${ingestionLogs.details}) AS quotes(id, quote)
      WHERE ${ingestionLogs.status} = ${snapshotStatus}
        AND quotes.id IN (${sql.join([...ids].map((id) => sql`${id}`), sql`, `)})
      ORDER BY quotes.id, ${ingestionLogs.createdAt} DESC, ${ingestionLogs.id} DESC
    `);
    const quotes = new Map(rows.map((row) => [row.id, row.quote]));
    for (const item of items) item.marketQuote = quotes.get(item.id);
  } catch (error) {
    console.warn('Unable to read stored market quotes:', error);
  }
}

export async function saveMarketQuoteSnapshot(quotes: Map<string, IpoMarketQuote>) {
  if (!quotes.size) return;

  await db.insert(ingestionLogs).values({
    status: snapshotStatus,
    recordsProcessed: quotes.size,
    details: Object.fromEntries(quotes),
  });

  for (const [ipoId, quote] of quotes) {
    if (!quote.ltp || quote.ltp <= 0) continue;
    const [row] = await db.select({ priceBandMax: ipos.priceBandMax, issuePrice: ipoListingResults.issuePrice, listingPrice: ipoListingResults.listingPrice, listingDate: ipoDates.listingDate })
      .from(ipos).leftJoin(ipoListingResults, eq(ipoListingResults.ipoId, ipos.id)).leftJoin(ipoDates, eq(ipoDates.ipoId, ipos.id)).where(eq(ipos.id, ipoId)).limit(1);
    const base = row?.issuePrice ? Number(row.issuePrice) : row?.priceBandMax ? Number(row.priceBandMax) : undefined;
    await db.update(ipos).set({ currentMarketPrice: String(quote.ltp), currentGainPct: base && base > 0 ? String(((quote.ltp - base) / base) * 100) : undefined, updatedAt: new Date() }).where(eq(ipos.id, ipoId));
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    if (row?.listingDate && String(row.listingDate) === today && base && base > 0) {
      await db.insert(ipoListingResults).values({ ipoId, issuePrice: String(base), listingPrice: String(quote.ltp), listedDate: today }).onConflictDoUpdate({ target: ipoListingResults.ipoId, set: { listingPrice: String(quote.ltp), listedDate: today } });
    }
  }
}
