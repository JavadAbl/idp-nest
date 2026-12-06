import { NextResponse } from 'next/server';
import { createPkce, authorizationUrl } from '@/oidc';
import { loadConfig } from '@/config';
import { verifierStore } from '@/session';

/** Start OIDC login: build the PKCE pair, remember the verifier under the
 *  state key, 302 → IdP /oidc/auth. */
export async function GET() {
  const cfg = loadConfig();
  const pkce = createPkce();
  // demo-grade store: the verifier rides under the state key until the
  // callback replaces it with the token set
  verifierStore.set(pkce.state, pkce.verifier);
  return NextResponse.redirect(authorizationUrl(cfg, pkce));
}
