import { NextResponse } from 'next/server';
import { createPkce, authorizationUrl } from '@/oidc';
import { loadConfig } from '@/config';
import { verifierStore } from '@/session';

/** Start OIDC login: build the PKCE pair (state + verifier + nonce),
 *  remember all three under the state key, 302 → IdP /oidc/auth. */
export async function GET() {
  const cfg = loadConfig();
  const pkce = createPkce();
  // demo-grade store: the verifier + nonce ride under the state key until
  // the callback consumes them (PKCE for the code exchange, nonce for the
  // ID-token replay check)
  verifierStore.set(pkce.state, { verifier: pkce.verifier, nonce: pkce.nonce });
  return NextResponse.redirect(authorizationUrl(cfg, pkce));
}
