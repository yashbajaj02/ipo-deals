import { NextRequest, NextResponse } from 'next/server';
import { refreshIpoLifecycle } from '@/lib/data/lifecycle';

function authorized(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return process.env.NODE_ENV === 'development';
  return req.headers.get('x-cron-secret') === secret || req.headers.get('Authorization') === `Bearer ${secret}`;
}

export async function POST(req: NextRequest) {
  if (!authorized(req)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  try { return NextResponse.json({ status: 'success', ...(await refreshIpoLifecycle()) }); }
  catch { return NextResponse.json({ status: 'error', error: 'Lifecycle refresh failed' }, { status: 500 }); }
}
