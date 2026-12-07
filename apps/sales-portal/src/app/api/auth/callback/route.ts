import { NextRequest, NextResponse } from 'next/server';
import { loadConfig } from '@/config';
import { codeExchange } from '@/oidc';
import { SESSION_COOKIE, saveSession, verifyIdToken, verifierStore } from '@/session';

/** OIDC callback: exchange code → tokens (PKCE verified server-side),
 *  validate the id_token (OIDC Core §3.1.3.7 — signature, iss, aud,
 *  exp, and the nonce from the login request; rejects replays and
 *  token-substitution attacks), then stash the token set under the
 *  state key and set the session cookie. */
export async function GET(req: NextRequest) {
  const cfg = loadConfig();
  const url = req.nextUrl;
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  const err = url.searchParams.get('error');

  if (err || !code || !state) {
    return NextResponse.json(
      { error: err ?? 'missing_code', description: url.searchParams.get('error_description') },
      { status: 400 },
    );
  }
  const pending = verifierStore.get(state);
  if (!pending) {
    return NextResponse.json({ error: 'unknown_state' }, { status: 400 });
  }

  try {
    const tokens = await codeExchange(cfg, code, pending.verifier);
    verifierStore.delete(state);

    // The one validation this client never did: prove the id_token was
    // minted for THIS login (nonce) and THIS client (aud) by THIS issuer
    // (iss/signature). A failure here means the token is not ours — no
    // session, no cookie, no tokens kept.
    if (!tokens.id_token) {
      return NextResponse.json({ error: 'missing_id_token' }, { status: 502 });
    }
    await verifyIdToken(cfg, tokens.id_token, pending.nonce);

    saveSession(state, tokens);

    // Redirect to the app root. NOT url.origin: Next builds request.nextUrl
    // from its BIND address, not the Host header, so it yields
    // http://0.0.0.0:4100 whenever the server listens on 0.0.0.0 (always in
    // the dev container, and next dev's default) — a URL browsers refuse to
    // navigate to. The redirect URI is by definition this app's public
    // browser-facing origin, so take it from there.
    const res = NextResponse.redirect(new URL('/', new URL(cfg.redirectUri).origin));
    res.cookies.set(SESSION_COOKIE, state, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 60 * 60 * 8,
    });
    return res;
  } catch (e) {
    // covers both the code exchange and the id_token validation above
    return NextResponse.json({ error: 'token_exchange_failed', description: String(e) }, { status: 502 });
  }
}
