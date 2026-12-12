import { NextRequest, NextResponse } from 'next/server';
import { asc, eq } from 'drizzle-orm';
import { db, isDatabaseConfigured } from '@/db';
import { isBeforeListing } from '@/lib/ipo-prices';
import { ipos, ipoDates, ipoGmpHistory } from '@/db/schema';

function addDay(value: string) { const date = new Date(`${value}T12:00:00Z`); date.setUTCDate(date.getUTCDate() + 1); return date.toISOString().slice(0, 10); }

export async function GET(_req: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  if (!isDatabaseConfigured()) return NextResponse.json({ data: [] });
  const { slug } = await params;
  const [ipo] = await db.select({ id: ipos.id }).from(ipos).where(eq(ipos.slug, slug)).limit(1);
  if (!ipo) return NextResponse.json({ error: 'IPO not found' }, { status: 404 });
  const [dates] = await db.select().from(ipoDates).where(eq(ipoDates.ipoId, ipo.id)).limit(1);
  const rows = await db.select().from(ipoGmpHistory).where(eq(ipoGmpHistory.ipoId, ipo.id)).orderBy(asc(ipoGmpHistory.sourceTimestamp));
  const points = rows.filter((row) => isBeforeListing(row.sourceTimestamp, dates?.listingDate ?? undefined) &&
    isBeforeListing(row.fetchedTimestamp, dates?.listingDate ?? undefined)).map((row) => ({ date: row.snapshotDateIst, gmpAmount: Number(row.gmpAmount), gmpPercentage: Number(row.gmpPercentage), estimatedListingPrice: row.estimatedListingPrice == null ? null : Number(row.estimatedListingPrice) }));
  const start = dates?.offerStartDate ? String(dates.offerStartDate) : points[0]?.date;
  const end = dates?.listingDate ? String(dates.listingDate) : points.at(-1)?.date;
  const byDate = new Map(points.map((point) => [point.date, point]));
  if (start && end) {
    let cursor = start; let previous = byDate.get(cursor);
    while (cursor <= end) {
      const current = byDate.get(cursor);
      if (current) previous = current;
      else if (previous) byDate.set(cursor, { ...previous, date: cursor });
      cursor = addDay(cursor);
    }
  }
  return NextResponse.json({ data: [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)), forwardFilled: true });
}
