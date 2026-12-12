import { NextResponse } from 'next/server';
import { loadConfig } from '@/config';
import { currentSession } from '@/session';

/**
 * Decoded-access-token view (docs/14 §1.4). The route verifies the caller's
 * session and decodes its access token SERVER-SIDE, returning only the
 * decoded JOSE header and claims plus the expiry arithmetic — never the
 * encoded JWT itself, so the browser never gets the credential in
 * script-readable form.
 */
export async function GET() {
  const cfg = loadConfig();
  const session = await currentSession(cfg);
  if (!session) {
    return NextResponse.json({ error: 'unauthenticated' }, { status: 401 });
  }

  const [header, payload] = session.tokens.access_token
    .split('.')
    .slice(0, 2)
    .map((seg) => JSON.parse(Buffer.from(seg, 'base64url').toString('utf8')));

  const exp = typeof payload.exp === 'number' ? payload.exp : null;
  const iat = typeof payload.iat === 'number' ? payload.iat : null;
  return NextResponse.json(
    {
      header,
      payload,
      issuedAt: iat !== null ? new Date(iat * 1000).toISOString() : null,
      expiresAt: exp !== null ? new Date(exp * 1000).toISOString() : null,
      lifetimeSeconds: exp !== null && iat !== null ? exp - iat : null,
      secondsLeft: exp !== null ? exp - Math.floor(Date.now() / 1000) : null,
    },
    { status: 200 },
  );
}
