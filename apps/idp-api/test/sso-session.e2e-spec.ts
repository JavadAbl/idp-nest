import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { createIdpTestApp } from './support/idp-test-app.js';
import { ensureFixtureNamespaces } from './support/fixture-namespaces.js';
import { ensureFixtureClients, HR_CLIENT, SALES_CLIENT } from './support/fixture-clients.js';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';
import { hashPassword } from '#common/utils/password.js';

/**
 * Single sign-on across clients — the point of an IdP.
 *
 * Clients send `prompt=consent` because oidc-provider silently drops
 * `offline_access` otherwise. That makes the consent prompt pending on EVERY
 * authorization, and this IdP has no consent UI (the login interaction
 * resolves it). So the interaction endpoint must distinguish:
 *
 *   - returning user with a live IdP session → approve silently, issue a code
 *   - first visit / prompt=login / no session   → show the login form
 *
 * Getting this wrong means opening a second client in the same browser asks
 * for the password again, which is the opposite of SSO.
 */
const IDP = 'http://localhost:3000';

interface ClientSpec {
  clientId: string;
  redirect: string;
  resource: string;
  /** Registered post_logout_redirect_uris entry the app sends on logout. */
  postLogoutRedirect: string;
}

const HR: ClientSpec = {
  clientId: HR_CLIENT.clientId,
  redirect: HR_CLIENT.redirect,
  resource: HR_CLIENT.resource,
  postLogoutRedirect: HR_CLIENT.postLogoutRedirect,
};
const SALES: ClientSpec = {
  clientId: SALES_CLIENT.clientId,
  redirect: SALES_CLIENT.redirect,
  resource: SALES_CLIENT.resource,
  postLogoutRedirect: SALES_CLIENT.postLogoutRedirect,
};

const PROBE_USER = 'sso-probe';
const PROBE_PASSWORD = 'sso-probe-password';

describe('SSO across clients', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await createIdpTestApp();
    await app.init();

    // Self-owned fixture, reset each run so a sibling suite's lockout or
    // password change cannot leak in.
    const prisma = app.get(PrismaProvider);
    const passwordHash = await hashPassword(PROBE_PASSWORD);
    const existing = await prisma.user.findUnique({ where: { username: PROBE_USER } });
    if (existing) {
      await prisma.user.update({ where: { id: existing.id }, data: { status: 'active' } });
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
          displayName: 'SSO Probe',
          status: 'active',
          localCredential: { create: { passwordHash } },
        },
      });
    }

    // Namespace login gate (docs/06): this suite logs in against the HR
    // AND sales fixture clients (SSO cross-client test).
    await ensureFixtureClients(prisma);
    await ensureFixtureNamespaces(prisma, PROBE_USER, [HR_CLIENT.namespace, SALES_CLIENT.namespace]);

    // The logout test sends post_logout_redirect_uri, which the provider
    // requires to be registered; ensureFixtureClients already applies these.
    for (const client of [HR, SALES]) {
      await prisma.oidcClient.update({
        where: { clientId: client.clientId },
        data: { postLogoutRedirectUris: JSON.stringify([client.postLogoutRedirect]) },
      });
    }
  }, 90_000);

  afterAll(async () => {
    await app?.close();
  });

  /** Kick off an authorization request and return the provider's redirect. */
  async function authorize(
    agent: ReturnType<typeof request.agent>,
    client: ClientSpec,
    extra: Record<string, string> = {},
  ) {
    const verifier = 'sso-verifier-0123456789abcdefghijklmnopqrstuvwxyz0123456789';
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const params = new URLSearchParams({
      client_id: client.clientId,
      response_type: 'code',
      scope: 'openid profile email offline_access',
      prompt: 'consent',
      redirect_uri: client.redirect,
      resource: client.resource,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state: 's',
      nonce: 'n',
      ...extra,
    });
    const res = await agent.get(`/oidc/auth?${params}`);
    return res;
  }

  /**
   * Follow the 303 chain until it reaches the client's redirect_uri. The IdP
   * derives its own resume URLs from the request Host header (supertest hits
   * 127.0.0.1:<ephemeral>), so "left the IdP" cannot be decided by comparing
   * origins — stop on the callback path instead.
   */
  async function follow(
    agent: ReturnType<typeof request.agent>,
    from: string,
    client: ClientSpec,
    maxHops = 6,
  ) {
    const callbackPath = new URL(client.redirect).pathname;
    let url = new URL(from, IDP);
    for (let hop = 0; hop < maxHops; hop++) {
      if (url.pathname === callbackPath) return url;
      const res = await agent.get(url.pathname + url.search);
      if (res.status !== 303 || !res.headers.location) return url;
      url = new URL(res.headers.location, IDP);
    }
    throw new Error(`did not reach ${client.redirect}, stuck at ${url.href}`);
  }

  /** Log in through the real interaction form; returns the browser session agent. */
  async function loginThroughForm(client: ClientSpec) {
    const agent = request.agent(app.getHttpServer());
    const auth = await authorize(agent, client);
    const interactionUrl = new URL(auth.headers.location, IDP);

    // First client: the form is served (200) — a password is genuinely needed.
    const form = await agent.get(interactionUrl.pathname + interactionUrl.search);
    expect(form.status).toBe(200);
    expect(form.text).toMatch(/name="password"/);
    // The branded page (آتیه‌سازان امید نسل امروز): RTL Persian, the logo,
    // and the form contract must all be present on the same render.
    expect(form.text).toMatch(/dir="rtl"/);
    expect(form.text).toMatch(/آتیه‌سازان امید نسل امروز/);
    expect(form.text).toMatch(/\/branding\/logo\.png/);
    expect(form.text).toMatch(/name="username"/);

    const submit = await agent
      .post(interactionUrl.pathname + interactionUrl.search)
      .send({ username: PROBE_USER, password: PROBE_PASSWORD });
    expect(submit.status).toBe(303);

    const landed = await follow(agent, submit.headers.location, client);
    expect(landed.pathname).toBe(new URL(client.redirect).pathname);
    expect(landed.searchParams.get('code')).toBeTruthy();
    return agent;
  }

  it('a second client in the same browser session needs no second password', async () => {
    const agent = await loginThroughForm(HR);

    // Same browser (same cookies), different client.
    const auth = await authorize(agent, SALES);
    const interactionUrl = new URL(auth.headers.location, IDP);

    // The SSO decision happens here: no form, just a redirect onward.
    const interaction = await agent.get(interactionUrl.pathname + interactionUrl.search);
    expect(interaction.status).toBe(303);
    expect(interaction.text).not.toMatch(/name="password"/);

    const landed = await follow(agent, interaction.headers.location, SALES);
    expect(landed.pathname).toBe(new URL(SALES.redirect).pathname);
    expect(landed.searchParams.get('code')).toBeTruthy();
  }, 120_000);

  it('prompt=login still forces the password form inside a live session', async () => {
    const agent = await loginThroughForm(HR);

    const auth = await authorize(agent, SALES, { prompt: 'login consent' });
    const interactionUrl = new URL(auth.headers.location, IDP);

    const form = await agent.get(interactionUrl.pathname + interactionUrl.search);
    expect(form.status).toBe(200);
    expect(form.text).toMatch(/name="password"/);
  }, 120_000);

  it('a disabled account gets the form, not a silent SSO grant', async () => {
    const agent = await loginThroughForm(HR);

    const prisma = app.get(PrismaProvider);
    const user = await prisma.user.findUnique({ where: { username: PROBE_USER } });
    await prisma.user.update({ where: { id: user!.id }, data: { status: 'disabled' } });
    try {
      const auth = await authorize(agent, SALES);
      const interactionUrl = new URL(auth.headers.location, IDP);
      const res = await agent.get(interactionUrl.pathname + interactionUrl.search);
      expect(res.status).toBe(200);
      expect(res.text).toMatch(/name="password"/);
    } finally {
      await prisma.user.update({ where: { id: user!.id }, data: { status: 'active' } });
    }
  }, 120_000);

  /**
   * Signing out of ONE relying app must not sign the user out of the IdP —
   * that is what makes SSO feel broken when a portal deletes only its own
   * cookie, so the next "Sign in with SSO" silently reuses the IdP session.
   * Killing the IdP session is the relying app's job: RP-initiated logout.
   */
  it('an app-local logout leaves the IdP session alive (why clients must call end_session)', async () => {
    const agent = await loginThroughForm(HR);

    // Simulate the portal dropping only its own cookie: nothing at the IdP.
    const auth = await authorize(agent, SALES);
    const interactionUrl = new URL(auth.headers.location, IDP);
    const res = await agent.get(interactionUrl.pathname + interactionUrl.search);
    expect(res.status).toBe(303); // straight through — still signed in
  }, 120_000);

  it('logging out at the IdP forces the login form on the next authorization', async () => {
    const agent = await loginThroughForm(HR);

    // RP-initiated logout, as the portals now do. The provider asks for an
    // explicit confirmation (CSRF protection), so the flow is GET → form,
    // then POST logout=yes.
    const end = await agent
      .get('/oidc/session/end')
      .query({ client_id: HR.clientId, post_logout_redirect_uri: HR.postLogoutRedirect });
    expect(end.status).toBe(200);
    const xsrf = /name="xsrf" value="([^"]+)"/.exec(end.text)?.[1];
    expect(xsrf).toBeTruthy();

    const confirm = await agent
      .post('/oidc/session/end/confirm')
      .type('form')
      .send({ xsrf, logout: 'yes' });
    expect(confirm.status).toBe(303);

    // The IdP session is gone: the NEXT client must ask for a password.
    const auth = await authorize(agent, SALES);
    const interactionUrl = new URL(auth.headers.location, IDP);
    const form = await agent.get(interactionUrl.pathname + interactionUrl.search);
    expect(form.status).toBe(200);
    expect(form.text).toMatch(/name="password"/);
  }, 120_000);

  it('end-session reconciles the registry + audit trail (provider calls no hook, so we hook session.destroyed)', async () => {
    const agent = await loginThroughForm(HR);
    const prisma = app.get(PrismaProvider);
    const user = await prisma.user.findUnique({ where: { username: PROBE_USER } });

    // The session row the login created — it must leave the active listing
    // and land as revoked in the durable registry.
    const activeBefore = await prisma.session.findMany({
      where: { userId: user!.id, status: 'active' },
    });
    expect(activeBefore.length).toBeGreaterThan(0);

    const end = await agent
      .get('/oidc/session/end')
      .query({ client_id: HR.clientId, post_logout_redirect_uri: HR.postLogoutRedirect });
    const xsrf = /name="xsrf" value="([^"]+)"/.exec(end.text)?.[1];
    expect(xsrf).toBeTruthy();
    const confirm = await agent
      .post('/oidc/session/end/confirm')
      .type('form')
      .send({ xsrf, logout: 'yes' });
    expect(confirm.status).toBe(303);

    // session.destroyed fires asynchronously — poll briefly for the hook.
    let revoked: { id: string; revokedBy: string | null; status: string } | null = null;
    for (let i = 0; i < 30 && !revoked; i++) {
      revoked = await prisma.session.findFirst({
        where: { userId: user!.id, status: 'revoked' },
      });
      if (!revoked) await new Promise((r) => setTimeout(r, 100));
    }
    expect(revoked).toBeTruthy();
    expect(revoked!.status).toBe('revoked');
    expect(revoked!.revokedBy).toBe('end-session');

    // Audit: session_revoked with the end-session provenance + a backchannel
    // delivery attempt (fixture client has no backchannel URI, so the audit
    // row only exists when one is registered — both suites share this client,
    // so assert the session_revoked row which is unconditional).
    const event = await prisma.securityEvent.findFirst({
      where: { type: 'session_revoked', userId: user!.id, detail: { contains: '"revokedBy":"end-session"' } },
      orderBy: { createdAt: 'desc' },
    });
    expect(event).toBeTruthy();
  }, 120_000);
});
