/**
 * Session + token verification for the sales-portal.
 *
 * Session store: a Map keyed by state (demo grade — same as
 * hr-portal-next; a real app persists the token set against its own
 * session) plus an httpOnly cookie carrying the key.
 *
 * Verification (RFC 9068 / OIDC Core): jose remote JWKS, resolved from
 * the issuer's discovery document; access tokens checked for iss = IdP,
 * aud = this service's resource, typ = at+jwt, 5 s clock tolerance.
 * ID tokens validated at the callback (iss/aud = clientId/exp/sig) with
 * the mandatory nonce comparison. claims[] and sid travel in the access
 * token (extraTokenClaims on the IdP side).
 */
import { cookies } from 'next/headers';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import type { PortalConfig } from './config.js';
import type { TokenSet } from './oidc.js';

export interface Session {
  state: string;
  tokens: TokenSet;
  /** Set once verified; claims[] filtered to the sales namespace by the IdP. */
  sub: string;
  username?: string;
  claims: string[];
  sid?: string;
}

// demo-grade in-memory store (cleared on restart).
// IMPORTANT: Next bundles each route handler separately — a plain module
// Map would be a DIFFERENT instance per route (login's verifier never
// visible to callback, callback's session never visible to me). Pinning
// the stores on globalThis keeps one instance across the server.
const g = globalThis as unknown as {
  __salesPortalSessions?: Map<string, Session>;
  __salesPortalVerifiers?: Map<string, PendingLogin>;
};
const sessions = (g.__salesPortalSessions ??= new Map<string, Session>());

/** What the login route parks under the state key until the callback
 *  consumes it: the PKCE verifier (code exchange) and the nonce (ID-token
 *  replay check — generated in createPkce, compared inside the returned
 *  id_token at the callback). */
export interface PendingLogin {
  verifier: string;
  nonce: string;
}

/** PKCE verifiers + nonces between login and callback — keyed by state. */
export const verifierStore = (g.__salesPortalVerifiers ??= new Map<string, PendingLogin>());
export const SESSION_COOKIE = 'sales_portal_session';

const discoveryCache = new Map<string, string>();
const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

/** Resolve the keyset URL from the issuer's discovery document (OIDC
 *  Discovery) rather than hardcoding /oidc/jwks — if the IdP ever moves
 *  the keyset, clients follow it with no code change.
 *
 *  Transport: discovery is fetched over internalIssuer (docker:
 *  host.docker.internal) and the advertised jwks_uri is rebased onto that
 *  same host, because from inside a container the public localhost URL is
 *  unreachable. The keys are identical whichever host serves them; token
 *  iss/aud verification below always uses the PUBLIC issuer. */
async function jwksFor(cfg: PortalConfig) {
  let jwksUrl = discoveryCache.get(cfg.internalIssuer);
  if (!jwksUrl) {
    const res = await fetch(new URL('/.well-known/openid-configuration', cfg.internalIssuer));
    if (!res.ok) throw new Error(`discovery ${res.status} at ${cfg.internalIssuer}`);
    const doc = (await res.json()) as { jwks_uri?: string };
    if (!doc.jwks_uri) throw new Error('discovery document has no jwks_uri');
    jwksUrl = new URL(new URL(doc.jwks_uri).pathname, cfg.internalIssuer).toString();
    discoveryCache.set(cfg.internalIssuer, jwksUrl);
  }
  let jwks = jwksCache.get(jwksUrl);
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(jwksUrl));
    jwksCache.set(jwksUrl, jwks);
  }
  return jwks;
}

/** Verify an access token and return the session context. Throws on any failure. */
export async function verifyAccessToken(cfg: PortalConfig, token: string): Promise<Session> {
  // iss/aud are the values baked into the token — always the PUBLIC
  // issuer/resource, even when JWKS was fetched via internalIssuer.
  // RFC 9068 §5: JWT access tokens carry typ 'at+jwt' — requiring it stops
  // a token minted for another purpose (an id_token, say) being replayed
  // here as an access token. 5 s clock skew per docs/14 §1.4.
  const { payload } = await jwtVerify(token, await jwksFor(cfg), {
    issuer: cfg.issuer,
    audience: cfg.resource,
    typ: 'at+jwt',
    clockTolerance: 5,
  });
  const claims = Array.isArray(payload.claims) ? (payload.claims as string[]) : [];
  return {
    state: '',
    tokens: { access_token: token },
    sub: String(payload.sub ?? ''),
    username: payload.preferred_username ? String(payload.preferred_username) : undefined,
    claims,
    sid: payload.sid ? String(payload.sid) : undefined,
  };
}

/** Validate the id_token at the callback (OIDC Core §3.1.3.7): signature
 *  against the issuer keyset, iss = public issuer, aud = THIS client (the
 *  id_token's audience is the client_id — NOT the resource indicator the
 *  access token carries), exp/iat with the same 5 s skew, and the nonce
 *  claim MUST equal the one this client generated at login — the replay
 *  check. Returns the verified payload; throws on any failure. */
export async function verifyIdToken(cfg: PortalConfig, idToken: string, expectedNonce: string) {
  const { payload } = await jwtVerify(idToken, await jwksFor(cfg), {
    issuer: cfg.issuer,
    audience: cfg.clientId,
    clockTolerance: 5,
    requiredClaims: ['exp', 'iat', 'sub'],
  });
  if (payload.nonce !== expectedNonce) {
    throw new Error('id_token nonce mismatch — possible replay');
  }
  return payload;
}

/** Read the caller's session from the cookie + verify its access token.
 *  Returns null when the access token is expired — the client should
 *  POST /api/auth/refresh (strict rotation) and retry. */
export async function currentSession(cfg: PortalConfig): Promise<Session | null> {
  const jar = await cookies();
  const key = jar.get(SESSION_COOKIE)?.value;
  const stored = key ? getStored(key) : undefined;
  if (!key || !stored) return null;
  try {
    return await verifyAccessToken(cfg, stored.tokens.access_token);
  } catch {
    return null;
  }
}

export function saveSession(state: string, tokens: TokenSet): void {
  sessions.set(state, { state, tokens, sub: '', claims: [] });
}

export function getStored(state: string): Session | undefined {
  return sessions.get(state);
}

export function updateTokens(state: string, tokens: TokenSet): void {
  const s = sessions.get(state);
  if (s) s.tokens = tokens;
}

/** Drop the stored token set — called when the app's own logout runs, so the
 *  refresh token cannot be replayed after the user signed out. */
export function clearSession(state: string): void {
  sessions.delete(state);
}

/** Dot-boundary claim match — the normative algorithm in docs/14 §1.5. */
export function hasClaim(claims: string[], required: string): boolean {
  if (claims.includes(required)) return true;
  const [svc, ctrl] = required.split('.');
  if (ctrl === undefined) return false;
  return claims.includes(svc) || claims.includes(`${svc}.*`);
}
