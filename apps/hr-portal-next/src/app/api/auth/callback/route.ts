import { NextRequest, NextResponse } from 'next/server';
import { loadConfig } from '@/config';
import { codeExchange } from '@/oidc';
import { SESSION_COOKIE, saveSession, verifierStore } from '@/session';

/** OIDC callback: exchange code → tokens (PKCE verified server-side),
 *  stash the token set under the state key, set the session cookie. */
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
  if (!verifierStore.has(state)) {
    return NextResponse.json({ error: 'unknown_state' }, { status: 400 });
  }

  try {
    const verifier = verifierStore.get(state);
    if (!verifier) {
      return NextResponse.json({ error: 'verifier_missing' }, { status: 400 });
    }
    const tokens = await codeExchange(cfg, code, verifier);
    verifierStore.delete(state);
    saveSession(state, tokens);

    const res = NextResponse.redirect(new URL('/', url.origin));
    res.cookies.set(SESSION_COOKIE, state, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 60 * 60 * 8,
    });
    return res;
  } catch (e) {
    return NextResponse.json({ error: 'token_exchange_failed', description: String(e) }, { status: 502 });
  }
}
