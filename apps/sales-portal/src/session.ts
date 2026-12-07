/**
 * Session + token verification for the sales-portal.
 *
 * Session store: a Map keyed by state (demo grade — same as
 * hr-portal-next; a real app persists the token set against its own
 * session) plus an httpOnly cookie carrying the key.
 *
 * Verification: jose remote JWKS (cached), iss = IdP, aud = this
 * service's resource. claims[] and sid travel in the access token
 * (extraTokenClaims on the IdP side).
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
  __salesPortalVerifiers?: Map<string, string>;
};
const sessions = (g.__salesPortalSessions ??= new Map<string, Session>());
/** PKCE verifiers between login and callback — keyed by state. */
export const verifierStore = (g.__salesPortalVerifiers ??= new Map<string, string>());
export const SESSION_COOKIE = 'sales_portal_session';

const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();
function jwksFor(base: string) {
  let jwks = jwksCache.get(base);
  if (!jwks) {
    // the IdP serves its keyset at /oidc/jwks (not the .json path).
    // Fetched server-side → internalIssuer (docker: host.docker.internal);
    // the keys are the same whichever host serves them.
    jwks = createRemoteJWKSet(new URL('/oidc/jwks', base));
    jwksCache.set(base, jwks);
  }
  return jwks;
}

/** Verify an access token and return the session context. Throws on any failure. */
export async function verifyAccessToken(cfg: PortalConfig, token: string): Promise<Session> {
  // iss/aud are the values baked into the token — always the PUBLIC
  // issuer/resource, even when JWKS was fetched via internalIssuer.
  const { payload } = await jwtVerify(token, jwksFor(cfg.internalIssuer), {
    issuer: cfg.issuer,
    audience: cfg.resource,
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
