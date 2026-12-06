import { NextRequest, NextResponse } from 'next/server';
import { getIposFromDatabaseOrFallback, getRecentPastIpos } from '@/lib/data/ipos';

/**
 * ==============================================================================
 * PUBLIC IPOS READ ENDPOINT
 * ==============================================================================
 * GET /api/ipos
 *
 * Rules:
 * 1. Reads ONLY from Neon PostgreSQL database cache.
 * 2. The Past tab includes only IPOs with a listing date in the recent seven-day
 *    window. Closed IPOs remain outside Past until their listing date arrives.
 * 3. Edge cached for high performance and low DB load.
 * ==============================================================================
 */

export async function GET(req: NextRequest) {
  try {
    const searchParams = req.nextUrl.searchParams;
    const status = searchParams.get('status');
    const tab = searchParams.get('tab');
    const categoryParam = searchParams.get('category');
    const category =
      categoryParam === 'MAINBOARD' || categoryParam === 'SME'
        ? (categoryParam as 'MAINBOARD' | 'SME')
        : 'ALL';

    if (status === 'LISTED' && tab !== 'past') {
      const pastIpos = await getRecentPastIpos({ category });

      return NextResponse.json(
        {
          success: true,
          data: pastIpos,
          count: pastIpos.length,
          timestamp: new Date().toISOString(),
        },
        {
          status: 200,
          headers: {
            'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=120',
          },
        }
      );
    }

    const catalog = await getIposFromDatabaseOrFallback();
    const ipos = tab === 'past'
      ? catalog.filter((ipo) => ipo.feedStage === 'PAST' && (category === 'ALL' || ipo.category === category))
        .sort((a, b) => (b.pastDate ?? '').localeCompare(a.pastDate ?? '') || a.companyName.localeCompare(b.companyName))
      : catalog;

    return NextResponse.json(
      {
        success: true,
        data: ipos,
        count: ipos.length,
        timestamp: new Date().toISOString(),
      },
      {
        status: 200,
        headers: {
          'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=300',
        },
      }
    );
  } catch (err) {
    return NextResponse.json(
      {
        success: false,
        error: err instanceof Error ? err.message : String(err),
      },
      { status: 500 }
    );
  }
}

