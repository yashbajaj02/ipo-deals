import { NextResponse } from 'next/server';

export async function GET() {
  const key = process.env.UPSTOX_API_KEY;
  const redirectUri = process.env.UPSTOX_REDIRECT_URI;
  if (!key || !redirectUri) return NextResponse.json({ error: 'Upstox OAuth is not configured.' }, { status: 500 });
  const params = new URLSearchParams({ client_id: key, redirect_uri: redirectUri, response_type: 'code' });
  return NextResponse.json({ url: `https://api.upstox.com/v2/login/authorization/dialog?${params.toString()}` });
}
