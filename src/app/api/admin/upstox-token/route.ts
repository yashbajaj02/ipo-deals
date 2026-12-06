import { NextRequest, NextResponse } from 'next/server';
import { setActiveUpstoxToken } from '@/lib/services/upstox-token';

export async function POST(req: NextRequest) {
  const secret = process.env.UPSTOX_ADMIN_SECRET || process.env.CRON_SECRET;
  const supplied = req.headers.get('x-admin-secret') || req.headers.get('Authorization')?.replace(/^Bearer\s+/i, '');
  if (!secret || supplied !== secret) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  if (typeof body.accessToken !== 'string' || body.accessToken.trim().length < 20) return NextResponse.json({ error: 'accessToken is required' }, { status: 400 });
  setActiveUpstoxToken(body.accessToken);
  return NextResponse.json({ status: 'ok', message: 'Upstox access token updated in memory.' });
}
