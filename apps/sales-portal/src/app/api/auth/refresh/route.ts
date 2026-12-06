import { NextResponse } from 'next/server';
import { loadConfig } from '@/config';
import { refreshToken } from '@/oidc';
import { SESSION_COOKIE, currentSession, getStored, updateTokens, verifyAccessToken } from '@/session';

/** Rotate the refresh token (strict rotation) and return the fresh identity
 *  view — the claims-sync heartbeat: claims granted/revoked on the IdP show
 *  up here on the next refresh. */
export async function POST() {
  const cfg = loadConfig();
  const jar = await (await import('next/headers')).cookies();
  const key = jar.get(SESSION_COOKIE)?.value;
  const stored = key ? getStored(key) : undefined;
  if (!key || !stored?.tokens.refresh_token) {
    return NextResponse.json({ error: 'no_refresh_token' }, { status: 401 });
  }

  try {
    const tokens = await refreshToken(cfg, stored.tokens.refresh_token);
    updateTokens(key, tokens);
    const session = await verifyAccessToken(cfg, tokens.access_token);
    return NextResponse.json({
      sub: session.sub,
      username: session.username,
      claims: session.claims,
      sid: session.sid,
    });
  } catch (e) {
    return NextResponse.json({ error: 'refresh_failed', description: String(e) }, { status: 401 });
  }
}
