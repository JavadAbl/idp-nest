import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { INestApplication } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { decodeJwt, decodeProtectedHeader } from 'jose';
import { createIdpTestApp } from './support/idp-test-app.js';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';
import { hashPassword } from '#common/utils/password.js';
import { ensureFixtureNamespaces } from './support/fixture-namespaces.js';
import { ensureFixtureClients, HR_CLIENT } from './support/fixture-clients.js';

/**
 * The OIDC surface external clients build against (docs/14). Everything here
 * is a contract a standard OIDC library depends on, so it is worth pinning:
 *
 * - discovery must advertise the scopes/claims clients actually get
 * - the id_token must carry profile/email claims when those scopes are asked for
 * - the token response's `scope` must include offline_access, or a standard
 *   library discards the refresh token it was handed
 *
 * Uses a dedicated local user, not the seeded `admin`: the e2e suites share
 * one IdP database, and phase4's lockout test (deliberately) and ad-sync's directory
 * sweep both mutate `admin`/`jdoe`. Depending on either would make this suite
 * fail whenever a sibling ran first — which is a property of the fixture, not
 * of the OIDC contract under test.
 */
const IDP = 'http://localhost:3000';
const REDIRECT = HR_CLIENT.redirect;
const RESOURCE = HR_CLIENT.resource;
const BASIC = Buffer.from(`${HR_CLIENT.clientId}:${HR_CLIENT.clientSecret}`).toString('base64');

const PROBE_USER = 'oidc-contract-probe';
const PROBE_PASSWORD = 'contract-probe-password';

describe('OIDC client contract (docs/14)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await createIdpTestApp();
    await app.init();

    // Idempotent, self-owned login fixture: reset the credential every run so
    // a prior lockout or password change cannot leak into this suite.
    const prisma = app.get(PrismaProvider);
    const passwordHash = await hashPassword(PROBE_PASSWORD);
    // email is asserted by the userinfo test — a fixture without one would
    // make "email scope releases email" untestable rather than passing.
    const probeEmail = `${PROBE_USER}@corp.local`;
    const existing = await prisma.user.findUnique({ where: { username: PROBE_USER } });
    if (existing) {
      await prisma.user.update({
        where: { id: existing.id },
        data: { status: 'active', email: probeEmail },
      });
      await prisma.localCredential.upsert({
        where: { userId: existing.id },
        update: { passwordHash, failedAttempts: 0, lockedUntil: null },
        create: { userId: existing.id, passwordHash },
      });
    } else {
      await prisma.user.create({
        data: {
          source: 'local',
          username: PROBE_USER,
          displayName: 'OIDC Contract Probe',
          email: probeEmail,
          status: 'active',
          localCredential: { create: { passwordHash } },
        },
      });
    }
    // Namespace login gate (docs/06): this suite logs in against the HR
    // fixture client.
    await ensureFixtureClients(prisma);
    await ensureFixtureNamespaces(prisma, PROBE_USER, [HR_CLIENT.namespace]);
  }, 90_000);

  afterAll(async () => {
    await app?.close();
  });
  async function login(scope: string) {
    const verifier = 'contract-verifier-0123456789abcdefghijklmnopqrstuvwxyz012345678';
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const agent = request.agent(app.getHttpServer());

    const auth = await agent.get(
      `/oidc/auth?client_id=${HR_CLIENT.clientId}&response_type=code&scope=${encodeURIComponent(scope)}` +
        `&prompt=consent&redirect_uri=${encodeURIComponent(REDIRECT)}&resource=${encodeURIComponent(RESOURCE)}` +
        `&code_challenge=${challenge}&code_challenge_method=S256&state=c&nonce=c-nonce`,
    );
    expect(auth.status).toBe(303);

    const interactionUrl = new URL(auth.headers.location, IDP);
    await agent.get(interactionUrl.pathname + interactionUrl.search);
    const submit = await agent
      .post(interactionUrl.pathname + interactionUrl.search)
      .send({ username: PROBE_USER, password: PROBE_PASSWORD });
    expect(submit.status).toBe(303);

    const resume = await agent.get(
      new URL(submit.headers.location, IDP).pathname + new URL(submit.headers.location, IDP).search,
    );
    const code = new URL(resume.headers.location, REDIRECT).searchParams.get('code');

    return request(app.getHttpServer())
      .post('/oidc/token')
      .set('authorization', `Basic ${BASIC}`)
      .type('form')
      .send({
        grant_type: 'authorization_code',
        code,
        redirect_uri: REDIRECT,
        code_verifier: verifier,
        resource: RESOURCE,
      });
  }

  it('discovery advertises the scopes and claims clients receive', async () => {
    const res = await request(app.getHttpServer()).get('/oidc/.well-known/openid-configuration');
    expect(res.status).toBe(200);
    expect(res.body.scopes_supported).toEqual(
      expect.arrayContaining(['openid', 'profile', 'email', 'offline_access']),
    );
    expect(res.body.claims_supported).toEqual(
      expect.arrayContaining(['sub', 'preferred_username', 'name', 'email', 'auth_source']),
    );
    // Documented path aliases — clients hardcode these from docs/14.
    expect(res.body.token_endpoint).toMatch(/\/oidc\/token$/);
    expect(res.body.userinfo_endpoint).toMatch(/\/oidc\/me$/);
    expect(res.body.jwks_uri).toMatch(/\/oidc\/jwks$/);
    expect(res.body.end_session_endpoint).toMatch(/\/oidc\/session\/end$/);
  }, 60_000);

  /**
   * Standard OIDC libraries discover at `{issuer}/.well-known/...`. The issuer
   * has no path component, so that is the SITE ROOT — and it must resolve,
   * otherwise a client configured with only the issuer can never start.
   */
  it('serves discovery at the issuer root, advertising /oidc-prefixed endpoints', async () => {
    const root = await request(app.getHttpServer()).get('/.well-known/openid-configuration');
    expect(root.status).toBe(200);
    expect(root.body.issuer).toBeTruthy();

    // The whole point of the alias: endpoints must still be reachable. Serving
    // the document at the root without the mount hint would advertise /auth,
    // /token, … which 404.
    expect(root.body.authorization_endpoint).toMatch(/\/oidc\/auth$/);
    expect(root.body.token_endpoint).toMatch(/\/oidc\/token$/);
    expect(root.body.jwks_uri).toMatch(/\/oidc\/jwks$/);

    // Byte-identical to the /oidc document apart from the derived URLs.
    const mounted = await request(app.getHttpServer()).get('/oidc/.well-known/openid-configuration');
    expect(root.body.scopes_supported).toEqual(mounted.body.scopes_supported);
    expect(root.body.issuer).toBe(mounted.body.issuer);
  }, 60_000);

  /**
   * Behind the outer TLS gateway, TLS terminates before the edge nginx.
   * Endpoint URLs are derived from the request, so the forwarded scheme must
   * be honoured — otherwise the document advertises http:// endpoints under
   * an https:// issuer, which standards-based clients reject.
   */
  it('advertises HTTPS endpoints when the request arrives through a TLS proxy', async () => {
    const res = await request(app.getHttpServer())
      .get('/.well-known/openid-configuration')
      .set('X-Forwarded-Proto', 'https')
      .set('X-Forwarded-Host', 'sso.corp.local')
      .set('host', 'sso.corp.local');

    expect(res.status).toBe(200);
    expect(res.body.authorization_endpoint).toBe('https://sso.corp.local/oidc/auth');
    expect(res.body.token_endpoint).toBe('https://sso.corp.local/oidc/token');
    expect(res.body.jwks_uri).toBe('https://sso.corp.local/oidc/jwks');
  }, 60_000);

  it('id_token carries profile/email claims and the response keeps offline_access', async () => {
    const token = await login('openid profile email offline_access');
    expect(token.status).toBe(200);
    expect(token.body.refresh_token).toBeTruthy();

    // A standard library checks this to decide whether to persist the refresh
    // token. It reported only "openid" when the grant's resource scope was
    // hardcoded to openid.
    expect(String(token.body.scope)).toContain('offline_access');

    const id = decodeJwt(token.body.id_token as string);
    expect(id.preferred_username).toBe(PROBE_USER);
    expect(id).toHaveProperty('auth_source');
    expect(id).toHaveProperty('name');
    // OIDC Core §3.1.3.7: the id_token must echo the authorization
    // request's nonce — clients compare it to reject replay/substitution
    expect(id.nonce).toBe('c-nonce');

    const at = decodeJwt(token.body.access_token as string);
    expect(at.aud).toBe(RESOURCE);
    expect(at).toHaveProperty('sid');
    // RFC 9068 §4.5-2: JWT access tokens carry typ 'at+jwt' — clients
    // require it so a token minted for another purpose cannot be replayed
    // as an access token
    const header = decodeProtectedHeader(token.body.access_token as string);
    expect(header.typ).toBe('at+jwt');
  }, 90_000);

  it('without offline_access there is no refresh token', async () => {
    const token = await login('openid profile');
    expect(token.status).toBe(200);
    expect(token.body.refresh_token).toBeFalsy();
  }, 90_000);

  /**
   * Discovery advertises userinfo_endpoint, so a standards-based client will
   * call it right after the code exchange to read the user's profile.
   *
   * oidc-provider's userinfo requires the access token to carry NO `aud`
   * (lib/actions/userinfo.js, validateAudience). This IdP issues only
   * resource-indicator JWTs — `aud` is always <issuer>/rs/<namespace>. So
   * unless the token is handled specially, EVERY userinfo call fails and the
   * endpoint in discovery is a lie.
   */
  it('the advertised userinfo endpoint works with the tokens this IdP issues', async () => {
    const token = await login('openid profile email');
    expect(token.status).toBe(200);

    const res = await request(app.getHttpServer())
      .get('/oidc/me')
      .set('authorization', `Bearer ${token.body.access_token}`);

    expect(res.status).toBe(200);
    expect(res.body.sub).toBeTruthy();
    expect(res.body.preferred_username).toBe(PROBE_USER);
    expect(res.body.email).toBe(`${PROBE_USER}@corp.local`);
  }, 90_000);

  it('a token from BEFORE the account was disabled is denied at userinfo once adEnabled flips', async () => {
    // Token issued while the account is healthy…
    const token = await login('openid profile email');
    expect(token.status).toBe(200);

    // …then the directory reports the account disabled (docs/03). The
    // login path refuses such users; userinfo must refuse their already-
    // issued tokens too, or a 10-minute access token would outlive the
    // disablement.
    const prisma = app.get(PrismaProvider);
    await prisma.user.update({
      where: { username: PROBE_USER },
      data: { adEnabled: false },
    });

    const res = await request(app.getHttpServer())
      .get('/oidc/me')
      .set('authorization', `Bearer ${token.body.access_token}`);
    expect(res.status).toBe(401);
    expect(res.body.error).toBe('invalid_token');

    // Restore for any test running after this one.
    await prisma.user.update({
      where: { username: PROBE_USER },
      data: { adEnabled: true },
    });
  }, 90_000);

  it('userinfo releases claims by scope and rejects bad tokens', async () => {
    const token = await login('openid');
    expect(token.status).toBe(200);

    // openid alone: identity only, no profile/email claims.
    const bare = await request(app.getHttpServer())
      .get('/oidc/me')
      .set('authorization', `Bearer ${token.body.access_token}`);
    expect(bare.status).toBe(200);
    expect(bare.body.sub).toBeTruthy();
    expect(bare.body.preferred_username).toBeUndefined();
    expect(bare.body.email).toBeUndefined();

    // A token that is not ours must not authenticate anyone.
    const junk = await request(app.getHttpServer())
      .get('/oidc/me')
      .set('authorization', 'Bearer not-a-real-token');
    expect(junk.status).toBe(401);
    expect(junk.body.error).toBe('invalid_token');

    const anon = await request(app.getHttpServer()).get('/oidc/me');
    expect(anon.status).toBe(401);
  }, 90_000);
});
