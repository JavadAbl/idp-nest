import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { INestApplication } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { decodeJwt } from 'jose';
import { createIdpTestApp } from './support/idp-test-app.js';

/**
 * The OIDC surface external clients build against (docs/14). Everything here
 * is a contract a standard OIDC library depends on, so it is worth pinning:
 *
 * - discovery must advertise the scopes/claims clients actually get
 * - the id_token must carry profile/email claims when those scopes are asked for
 * - the token response's `scope` must include offline_access, or a standard
 *   library discards the refresh token it was handed
 */
const IDP = 'http://localhost:3000';
const REDIRECT = 'http://localhost:4100/api/auth/callback';
const RESOURCE = 'http://localhost:3000/rs/hr';
const BASIC = Buffer.from('hr-portal:hr-secret').toString('base64');

describe('OIDC client contract (docs/14)', () => {
  async function login(app: INestApplication, scope: string) {
    const verifier = 'contract-verifier-0123456789abcdefghijklmnopqrstuvwxyz012345678';
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const agent = request.agent(app.getHttpServer());

    const auth = await agent.get(
      `/oidc/auth?client_id=hr-portal&response_type=code&scope=${encodeURIComponent(scope)}` +
        `&prompt=consent&redirect_uri=${encodeURIComponent(REDIRECT)}&resource=${encodeURIComponent(RESOURCE)}` +
        `&code_challenge=${challenge}&code_challenge_method=S256&state=c&nonce=c-nonce`,
    );
    expect(auth.status).toBe(303);

    const interactionUrl = new URL(auth.headers.location, IDP);
    await agent.get(interactionUrl.pathname + interactionUrl.search);
    const submit = await agent
      .post(interactionUrl.pathname + interactionUrl.search)
      .send({ username: 'admin', password: process.env.IDP_ADMIN_PASSWORD ?? 'admin' });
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
    const app = await createIdpTestApp();
    await app.init();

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

    await app.close();
  }, 60_000);

  /**
   * Standard OIDC libraries discover at `{issuer}/.well-known/...`. The issuer
   * has no path component, so that is the SITE ROOT — and it must resolve,
   * otherwise a client configured with only the issuer can never start.
   */
  it('serves discovery at the issuer root, advertising /oidc-prefixed endpoints', async () => {
    const app = await createIdpTestApp();
    await app.init();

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

    await app.close();
  }, 60_000);

  /**
   * Behind the edge, TLS terminates at nginx. Endpoint URLs are derived from
   * the request, so the forwarded scheme must be honoured — otherwise the
   * document advertises http:// endpoints under an https:// issuer, which
   * standards-based clients reject.
   */
  it('advertises HTTPS endpoints when the request arrives through a TLS proxy', async () => {
    const app = await createIdpTestApp();
    await app.init();

    const res = await request(app.getHttpServer())
      .get('/.well-known/openid-configuration')
      .set('X-Forwarded-Proto', 'https')
      .set('X-Forwarded-Host', 'sso.corp.local')
      .set('host', 'sso.corp.local');

    expect(res.status).toBe(200);
    expect(res.body.authorization_endpoint).toBe('https://sso.corp.local/oidc/auth');
    expect(res.body.token_endpoint).toBe('https://sso.corp.local/oidc/token');
    expect(res.body.jwks_uri).toBe('https://sso.corp.local/oidc/jwks');

    await app.close();
  }, 60_000);

  it('id_token carries profile/email claims and the response keeps offline_access', async () => {
    const app = await createIdpTestApp();
    await app.init();

    const token = await login(app, 'openid profile email offline_access');
    expect(token.status).toBe(200);
    expect(token.body.refresh_token).toBeTruthy();

    // A standard library checks this to decide whether to persist the refresh
    // token. It reported only "openid" when the grant's resource scope was
    // hardcoded to openid.
    expect(String(token.body.scope)).toContain('offline_access');

    const id = decodeJwt(token.body.id_token as string);
    expect(id.preferred_username).toBe('admin');
    expect(id).toHaveProperty('auth_source');

    const at = decodeJwt(token.body.access_token as string);
    expect(at.aud).toBe(RESOURCE);
    expect(at).toHaveProperty('sid');

    await app.close();
  }, 90_000);

  it('without offline_access there is no refresh token', async () => {
    const app = await createIdpTestApp();
    await app.init();

    const token = await login(app, 'openid profile');
    expect(token.status).toBe(200);
    expect(token.body.refresh_token).toBeFalsy();

    await app.close();
  }, 90_000);
});
