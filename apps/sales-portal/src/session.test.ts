/**
 * Unit tests for token validation in the sales-portal's session layer —
 * the OIDC Core §3.1.3.7 (id_token) and RFC 9068 §5 (access token)
 * checks every client of this IdP must perform (docs/14 §1.3–1.4).
 *
 * A local http server plays the IdP's transport role: it serves the
 * discovery document and the JWKS at the paths the real IdP uses, on an
 * ephemeral port that becomes internalIssuer. Tokens are signed with a
 * real throwaway ES256 key — the same alg/shape the IdP issues — so
 * signature, iss, aud, typ, exp and nonce failures are all exercised for
 * real, not by mocking jose.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import { generateKeyPairSync } from 'node:crypto';
import { SignJWT, exportJWK, type JWTPayload } from 'jose';

// the module under test reads cookies() only in currentSession — not
// touched here. jsdom not needed; route handlers are not under test.
vi.mock('next/headers', () => ({ cookies: vi.fn() }));

import { verifyAccessToken, verifyIdToken, verifierStore } from './session.js';
import type { PortalConfig } from './config.js';

const ISSUER = 'http://localhost:3000';
const CLIENT_ID = 'sales-portal';
const RESOURCE = `${ISSUER}/rs/sales`;

let server: Server;
let base = '';
const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const jwk = { ...(await exportJWK(publicKey)), kid: 'test-key-1', alg: 'ES256', use: 'sig' };

const cfg = (): PortalConfig => ({
  port: 4200,
  issuer: ISSUER,
  internalIssuer: base, // transport goes to the fixture
  resource: RESOURCE,
  clientId: CLIENT_ID,
  clientSecret: 'sales-secret',
  redirectUri: 'http://localhost:4200/api/auth/callback',
  postLogoutRedirectUri: 'http://localhost:4200/',
});

async function sign(
  payload: JWTPayload,
  header: { typ?: string; kid?: string } = { typ: 'at+jwt' },
): Promise<string> {
  return new SignJWT(payload)
    .setProtectedHeader({ alg: 'ES256', kid: header.kid ?? 'test-key-1', ...(header.typ ? { typ: header.typ } : {}) })
    .sign(privateKey);
}

const now = () => Math.floor(Date.now() / 1000);

async function accessToken(
  over: Partial<JWTPayload> = {},
  header: { typ?: string } = { typ: 'at+jwt' },
): Promise<string> {
  return sign(
    {
      iss: ISSUER,
      aud: RESOURCE,
      sub: 'user-1',
      exp: now() + 600,
      iat: now(),
      claims: ['sales', 'sales.deals.list'],
      sid: 'sid-1',
      ...over,
    },
    header,
  );
}

async function idToken(over: Partial<JWTPayload> = {}): Promise<string> {
  return sign(
    {
      iss: ISSUER,
      aud: CLIENT_ID,
      sub: 'user-1',
      exp: now() + 300,
      iat: now(),
      nonce: 'the-nonce',
      preferred_username: 'jdoe',
      ...over,
    },
    // id_tokens do not carry typ: at+jwt — that profile is for access tokens
    { typ: undefined },
  );
}

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = req.url ?? '';
    if (url === '/.well-known/openid-configuration') {
      res.setHeader('content-type', 'application/json');
      // the ADVERTISED jwks_uri names the public issuer; the client must
      // rebase it onto internalIssuer (its transport host) — same as docker
      res.end(JSON.stringify({ issuer: ISSUER, jwks_uri: `${ISSUER}/oidc/jwks` }));
      return;
    }
    if (url === '/oidc/jwks') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ keys: [jwk] }));
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterAll(async () => {
  // closeAllConnections (Node ≥18.2) drops keep-alive sockets so close()
  // doesn't hang waiting for them; it returns void, not a promise
  server.closeAllConnections?.();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  verifierStore.clear();
});

describe('verifyAccessToken (RFC 9068 §5)', () => {
  it('accepts a well-formed access token and maps the session', async () => {
    const session = await verifyAccessToken(cfg(), await accessToken());
    expect(session.sub).toBe('user-1');
    expect(session.claims).toEqual(['sales', 'sales.deals.list']);
    expect(session.sid).toBe('sid-1');
  });

  it('rejects a foreign issuer', async () => {
    await expect(verifyAccessToken(cfg(), await accessToken({ iss: 'http://evil.example' }))).rejects.toThrow();
  });

  it('rejects a token audience for another service', async () => {
    await expect(verifyAccessToken(cfg(), await accessToken({ aud: `${ISSUER}/rs/hr` }))).rejects.toThrow();
  });

  it('rejects a token without the at+jwt typ header', async () => {
    // header override — typ is a protected-header field, not a payload claim
    await expect(verifyAccessToken(cfg(), await accessToken({}, { typ: undefined }))).rejects.toThrow();
  });

  it('rejects an expired token', async () => {
    await expect(verifyAccessToken(cfg(), await accessToken({ exp: now() - 30 }))).rejects.toThrow();
  });

  it('rejects a signature by an unknown key', async () => {
    // a well-formed token signed with a kid the JWKS does not advertise
    const forged = await new SignJWT({ iss: ISSUER, aud: RESOURCE, sub: 'user-1', exp: now() + 600, iat: now() })
      .setProtectedHeader({ alg: 'ES256', kid: 'not-in-jwks', typ: 'at+jwt' })
      .sign(privateKey);
    await expect(verifyAccessToken(cfg(), forged)).rejects.toThrow();
  });

  it('tolerates 5 s of clock skew', async () => {
    // exp 3 s in the past: fails without clockTolerance, passes with it
    const session = await verifyAccessToken(cfg(), await accessToken({ exp: now() - 3 }));
    expect(session.sub).toBe('user-1');
  });
});

describe('verifyIdToken (OIDC Core §3.1.3.7)', () => {
  it('accepts the id_token this login initiated and returns its payload', async () => {
    const payload = await verifyIdToken(cfg(), await idToken(), 'the-nonce');
    expect(payload.sub).toBe('user-1');
    expect(payload.preferred_username).toBe('jdoe');
  });

  it('rejects a nonce from a different login (replay/substitution)', async () => {
    await expect(verifyIdToken(cfg(), await idToken(), 'a-different-nonce')).rejects.toThrow(/nonce/);
  });

  it('rejects an id_token with no nonce claim at all', async () => {
    const token = await sign(
      { iss: ISSUER, aud: CLIENT_ID, sub: 'user-1', exp: now() + 300, iat: now() },
      { typ: undefined },
    );
    await expect(verifyIdToken(cfg(), token, 'the-nonce')).rejects.toThrow(/nonce/);
  });

  it("rejects an id_token for another client's audience", async () => {
    await expect(verifyIdToken(cfg(), await idToken({ aud: 'hr-portal' }), 'the-nonce')).rejects.toThrow();
  });

  it('rejects an expired id_token', async () => {
    await expect(verifyIdToken(cfg(), await idToken({ exp: now() - 30 }), 'the-nonce')).rejects.toThrow();
  });
});
