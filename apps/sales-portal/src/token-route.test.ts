/**
 * Unit tests for the decoded-access-token route (docs/14 §1.4) —
 * /api/auth/token. The route handler is imported directly and invoked
 * against a real ES256-signed at+jwt, verified through the REAL jose
 * path: a local http server plays the IdP's transport role (discovery +
 * JWKS at the paths the real IdP uses), the same fixture pattern
 * session.test.ts uses — no jose mocking.
 *
 * What must hold:
 *   - a live session yields 200 with the JOSE header (alg ES256, typ
 *     at+jwt) and the claims payload, plus the expiry arithmetic;
 *   - an expired/absent session yields 401, not a decoded blob;
 *   - the response never contains the encoded JWT itself (no long
 *     base64url segment anywhere in the JSON).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import { generateKeyPairSync } from 'node:crypto';
import { SignJWT, exportJWK, type JWTPayload } from 'jose';

// currentSession reads cookies() from next/headers; the store is fed
// directly instead (saveSession), which is what the callback does.
vi.mock('next/headers', () => ({ cookies: vi.fn() }));

import { saveSession, SESSION_COOKIE, clearSession } from './session.js';
import { GET } from './app/api/auth/token/route.js';

const ISSUER = 'http://localhost:3000';
const RESOURCE = `${ISSUER}/rs/sales`;

const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const jwk = { ...(await exportJWK(publicKey)), kid: 'test-key-1', alg: 'ES256', use: 'sig' };

let server: Server;
let base = '';

const now = () => Math.floor(Date.now() / 1000);

async function atJwt(over: Partial<JWTPayload> = {}): Promise<string> {
  return new SignJWT({
    iss: ISSUER,
    aud: RESOURCE,
    sub: 'user-1',
    exp: now() + 600,
    iat: now(),
    claims: ['sales', 'sales.deals.list'],
    sid: 'sid-1',
    preferred_username: 'jdoe',
    ...over,
  })
    .setProtectedHeader({ alg: 'ES256', typ: 'at+jwt', kid: 'test-key-1' })
    .sign(privateKey);
}

const STATE = 'token-route-state';

/** Point the mocked cookies() at a jar holding our session key (or none). */
async function cookieJar(value: string | null) {
  const { cookies } = await import('next/headers');
  vi.mocked(cookies).mockResolvedValue({
    get: (name: string) => (value && name === SESSION_COOKIE ? { value } : undefined),
  } as never);
}

beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === '/.well-known/openid-configuration') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jwks_uri: `${ISSUER}/oidc/jwks` }));
    } else if (req.url === '/oidc/jwks') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ keys: [jwk] }));
    } else {
      res.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  // loadConfig() inside the route picks these up: transport goes to the
  // fixture, iss/aud stay the public values baked into the tokens.
  process.env.IDP_ISSUER = ISSUER;
  process.env.IDP_INTERNAL_ISSUER = base;
  process.env.IDP_RESOURCE = RESOURCE;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  clearSession(STATE);
});

describe('GET /api/auth/token (decoded access token view)', () => {
  it('401 when no session cookie is present', async () => {
    await cookieJar(null);
    const res = await GET();
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toBe('unauthenticated');
  });

  it('decodes the session token: JOSE header, claims, expiry arithmetic', async () => {
    saveSession(STATE, { access_token: await atJwt() } as never);
    await cookieJar(STATE);

    const res = await GET();
    expect(res.status).toBe(200);
    const view = await res.json();

    expect(view.header.alg).toBe('ES256');
    expect(view.header.typ).toBe('at+jwt');
    expect(view.payload.sub).toBe('user-1');
    expect(view.payload.claims).toEqual(['sales', 'sales.deals.list']);
    expect(view.payload.preferred_username).toBe('jdoe');
    expect(view.lifetimeSeconds).toBe(600);
    expect(view.secondsLeft).toBeGreaterThan(590);
    expect(view.secondsLeft).toBeLessThanOrEqual(600);
    expect(view.issuedAt).toBeTypeOf('string');
    expect(new Date(view.expiresAt).getTime()).toBeGreaterThan(Date.now());
  });

  it('401 when the stored token is expired (verification fails)', async () => {
    // Signed by the fixture key but exp in the past: currentSession's
    // jwtVerify rejects it, the route must surface 401, never a decode.
    saveSession(STATE, { access_token: await atJwt({ exp: now() - 30, iat: now() - 630 }) } as never);
    await cookieJar(STATE);

    const res = await GET();
    expect(res.status).toBe(401);
  });

  it('the response never carries the encoded JWT', async () => {
    const token = await atJwt();
    saveSession(STATE, { access_token: token } as never);
    await cookieJar(STATE);

    const res = await GET();
    const raw = JSON.stringify(await res.json());
    // An encoded JWT segment is a long base64url run; the decoded view has none.
    expect(raw).not.toMatch(/[A-Za-z0-9_-]{80,}/);
    // And the encoded token itself must not appear anywhere.
    expect(raw).not.toContain(token);
  });
});
