import { NextResponse } from 'next/server';
import { loadConfig } from '@/config';
import { userinfo } from '@/oidc';
import { currentSession } from '@/session';

/**
 * UserInfo demo pass-through — what a standard OIDC library does after the
 * code exchange (docs/14 §1.4.1).
 *
 * The access token is verified locally before the call, so this route is
 * not a proxy for arbitrary tokens: only the caller's own session token can
 * reach /oidc/me through it. The IdP's status and RFC 6750 challenge are
 * echoed back unchanged — the point of the demo is to show the wire
 * response, not to hide it.
 */
export async function GET() {
  const cfg = loadConfig();
  const session = await currentSession(cfg);
  if (!session) {
    return NextResponse.json({ error: 'unauthenticated' }, { status: 401 });
  }

  const result = await userinfo(cfg, session.tokens.access_token);
  return NextResponse.json(
    {
      endpoint: new URL('/oidc/me', cfg.issuer).toString(),
      status: result.status,
      body: result.body,
      wwwAuthenticate: result.challenge ?? null,
    },
    { status: 200 },
  );
}
