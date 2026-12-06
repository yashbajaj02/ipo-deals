import { NextRequest, NextResponse } from 'next/server';
import { setActiveUpstoxToken } from '@/lib/services/upstox-token';

export async function GET(req: NextRequest) {
  const code = req.nextUrl.searchParams.get('code');
  if (!code || !process.env.UPSTOX_API_KEY || !process.env.UPSTOX_API_SECRET || !process.env.UPSTOX_REDIRECT_URI) return NextResponse.json({ error: 'Missing Upstox OAuth configuration or authorization code.' }, { status: 400 });
  const form = new URLSearchParams({ code, client_id: process.env.UPSTOX_API_KEY, client_secret: process.env.UPSTOX_API_SECRET, redirect_uri: process.env.UPSTOX_REDIRECT_URI, grant_type: 'authorization_code' });
  const response = await fetch('https://api.upstox.com/v2/login/authorization/token', { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' }, body: form, signal: AbortSignal.timeout(15000) });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || typeof body.access_token !== 'string') return NextResponse.json({ error: 'Upstox token exchange failed.' }, { status: 502 });
  setActiveUpstoxToken(body.access_token);
  return NextResponse.json({ status: 'ok', message: 'Upstox token refreshed in memory.' });
}
