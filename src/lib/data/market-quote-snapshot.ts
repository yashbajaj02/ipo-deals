import { eq, inArray, sql } from 'drizzle-orm';
import { db } from '@/db';
import { ipos, ipoDates, ipoListingResults, ipoMarketQuotes } from '@/db/schema';
import type { IpoItem, IpoMarketQuote } from '@/types/ipo';

export async function readMarketQuoteSnapshot(items: IpoItem[]): Promise<void> {
  if (!items.length) return;
  try {
    const rows = await db.select().from(ipoMarketQuotes)
      .where(inArray(ipoMarketQuotes.ipoId, items.map((item) => item.id)));
    const quotes = new Map(rows.map((row) => [row.ipoId, {
      source: row.source ?? undefined,
      ltp: Number(row.ltp),
      change: row.change == null ? undefined : Number(row.change),
      changePercent: row.changePercent == null ? undefined : Number(row.changePercent),
      previousClose: row.previousClose == null ? undefined : Number(row.previousClose),
      volume: row.volume == null ? undefined : Number(row.volume),
      lastUpdated: row.lastUpdated.toISOString(),
    } satisfies IpoMarketQuote]));
    for (const item of items) item.marketQuote = quotes.get(item.id);
  } catch (error) {
    console.warn('Unable to read stored market quotes:', error);
  }
}

export async function saveMarketQuoteSnapshot(quotes: Map<string, IpoMarketQuote>, options: { captureListingPrice?: boolean } = {}) {
  if (!quotes.size) return;
  const fetchedAt = new Date();

  for (const [ipoId, quote] of quotes) {
    const lastUpdated = quote.lastUpdated ? new Date(quote.lastUpdated) : fetchedAt;
    if (!Number.isFinite(lastUpdated.getTime())) continue;
    if (options.captureListingPrice && quote.listingPrice && quote.listingPrice > 0) {
      const [row] = await db.select({ listingDate: ipoDates.listingDate })
        .from(ipoDates).where(eq(ipoDates.ipoId, ipoId)).limit(1);
      const observedDay = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
      }).format(lastUpdated);
      if (row?.listingDate && String(row.listingDate) === observedDay) {
        await db.insert(ipoListingResults).values({
          ipoId, issuePrice: '0', listingPrice: String(quote.listingPrice), listedDate: observedDay,
        }).onConflictDoUpdate({
          target: ipoListingResults.ipoId,
          set: { listingPrice: String(quote.listingPrice) },
          setWhere: sql`${ipoListingResults.listingPrice} <= 0`,
        });
      }
    }

    if (options.captureListingPrice || !quote.ltp || quote.ltp <= 0) continue;
    const [existing] = await db.select().from(ipoMarketQuotes).where(eq(ipoMarketQuotes.ipoId, ipoId)).limit(1);
    if (existing && lastUpdated.getTime() < existing.lastUpdated.getTime()) continue;

    await db.insert(ipoMarketQuotes).values({
      ipoId,
      source: quote.source ?? null,
      ltp: String(quote.ltp),
      change: quote.change == null ? null : String(quote.change),
      changePercent: quote.changePercent == null ? null : String(quote.changePercent),
      previousClose: quote.previousClose == null ? null : String(quote.previousClose),
      volume: quote.volume == null ? null : String(quote.volume),
      lastUpdated,
      fetchedAt,
    }).onConflictDoUpdate({
      target: ipoMarketQuotes.ipoId,
      set: {
        source: quote.source ?? null,
        ltp: String(quote.ltp),
        change: quote.change == null ? null : String(quote.change),
        changePercent: quote.changePercent == null ? null : String(quote.changePercent),
        previousClose: quote.previousClose == null ? null : String(quote.previousClose),
        volume: quote.volume == null ? null : String(quote.volume),
        lastUpdated,
        fetchedAt,
      },
      setWhere: sql`EXCLUDED.last_updated >= ${ipoMarketQuotes.lastUpdated}`,
    });

    await db.update(ipos).set({
      currentMarketPrice: String(quote.ltp),
      updatedAt: fetchedAt,
    }).where(eq(ipos.id, ipoId));
  }
}
