/**
 * OIDC client for the sales-portal — hand-rolled against the contract in
 * docs/14 (no shared client library exists; external services implement this
 * spec themselves, usually via a standard OIDC library):
 *
 * - authorization: PKCE S256 + resource indicator + prompt=consent when
 *   offline_access is scoped (the IdP resolves it without a consent page;
 *   without it refresh tokens are silently dropped)
 * - token exchange: client_secret_basic + PKCE verifier
 * - refresh: strict rotation (the caller must persist the replacement)
 */
import { createHash, randomBytes } from 'node:crypto';
import type { PortalConfig } from './config.js';

export interface TokenSet {
  access_token: string;
  refresh_token?: string;
  id_token?: string;
  expires_in?: number;
  token_type?: string;
}

const b64url = (buf: Buffer) => buf.toString('base64url');

export function createPkce(): { verifier: string; challenge: string; state: string; nonce: string } {
  const verifier = b64url(randomBytes(48));
  return {
    verifier,
    challenge: b64url(createHash('sha256').update(verifier).digest()),
    state: b64url(randomBytes(16)),
    // OIDC Core §3.1.2.1: replay protection for the ID token. Generated
    // HERE so the login route can store it — the callback then compares it
    // against the nonce claim inside the returned id_token.
    nonce: b64url(randomBytes(16)),
  };
}

export function authorizationUrl(
  cfg: PortalConfig,
  pkce: { challenge: string; state: string; nonce: string },
): string {
  const url = new URL('/oidc/auth', cfg.issuer);
  url.searchParams.set('client_id', cfg.clientId);
  url.searchParams.set('redirect_uri', cfg.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', 'openid profile email offline_access');
  url.searchParams.set('state', pkce.state);
  url.searchParams.set('nonce', pkce.nonce);
  url.searchParams.set('code_challenge', pkce.challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('resource', cfg.resource);
  // offline_access requires prompt=consent (scope dropped otherwise)
  url.searchParams.set('prompt', 'consent');
  return url.toString();
}

async function tokenRequest(cfg: PortalConfig, body: Record<string, string>): Promise<TokenSet> {
  const basic = Buffer.from(`${cfg.clientId}:${cfg.clientSecret}`).toString('base64');
  // server-to-server: internalIssuer (docker: host.docker.internal), while
  // the authorization redirect the BROWSER follows uses the public issuer.
  const res = await fetch(new URL('/oidc/token', cfg.internalIssuer), {
    method: 'POST',
    headers: {
      authorization: `Basic ${basic}`,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams(body).toString(),
  });
  const json = (await res.json().catch(() => ({}))) as TokenSet & { error?: string; error_description?: string };
  if (!res.ok) {
    throw new Error(`token endpoint ${res.status}: ${json.error ?? 'unknown'} — ${json.error_description ?? ''}`);
  }
  return json;
}

export function codeExchange(cfg: PortalConfig, code: string, verifier: string): Promise<TokenSet> {
  return tokenRequest(cfg, {
    grant_type: 'authorization_code',
    code,
    redirect_uri: cfg.redirectUri,
    code_verifier: verifier,
    resource: cfg.resource,
  });
}

export function refreshToken(cfg: PortalConfig, token: string): Promise<TokenSet> {
  return tokenRequest(cfg, {
    grant_type: 'refresh_token',
    refresh_token: token,
    resource: cfg.resource,
  });
}

export interface UserinfoResult {
  status: number;
  body: Record<string, unknown>;
  /** RFC 6750 challenge the IdP attaches to a 401/403. */
  challenge?: string;
}

/**
 * UserInfo (OIDC Core §5.3) — the profile call a standard library makes right
 * after the code exchange. The IdP serves it at /oidc/me (docs/14 §1.4.1):
 * its built-in UserInfo rejects the resource-indicator tokens this IdP
 * issues, so the endpoint is served by the IdP itself.
 *
 * Server-to-server like the token endpoint → internalIssuer. The token's
 * iss/aud still name the PUBLIC issuer/resource; only the transport host
 * differs.
 *
 * The response comes back as-is (status included) instead of being thrown:
 * the demo page shows exactly what an external client would receive.
 */
export async function userinfo(cfg: PortalConfig, accessToken: string): Promise<UserinfoResult> {
  const res = await fetch(new URL('/oidc/me', cfg.internalIssuer), {
    headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' },
    cache: 'no-store',
  });
  return {
    status: res.status,
    body: (await res.json().catch(() => ({}))) as Record<string, unknown>,
    challenge: res.headers.get('www-authenticate') ?? undefined,
  };
}

/**
 * RP-initiated logout (OIDC RP-Initiated Logout 1.0).
 *
 * Deleting this app's cookie only ends THIS app's session — the browser is
 * still signed in to the IdP, so the next "Sign in with SSO" would silently
 * reuse that session. The IdP session has to be ended at the IdP.
 *
 * `client_id` (rather than `id_token_hint`) is deliberate: the hint must be a
 * valid id_token, and an expired one would make logout fail exactly when a
 * user wants out. With client_id the IdP only needs the client to exist.
 */
export function endSessionUrl(cfg: PortalConfig): string {
  const url = new URL('/oidc/session/end', cfg.issuer);
  url.searchParams.set('client_id', cfg.clientId);
  url.searchParams.set('post_logout_redirect_uri', cfg.postLogoutRedirectUri);
  return url.toString();
}
