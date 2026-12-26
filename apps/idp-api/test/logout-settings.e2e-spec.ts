/**
 * Logout settings e2e (admin console → Logout):
 *   1. GET /api/logout/settings serves the built-in default ('choice') before any save
 *   2. the endpoint requires the admin token; PUT rejects unknown modes (400)
 *   3. PUT persists the mode and the /oidc/session/end page changes WITHOUT a restart:
 *        - 'choice'   → confirmation has both buttons ("yes" + "stay signed in")
 *        - 'all-apps' → single unconditional button, no stay option
 *        - 'all-apps' + a valid id_token_hint → the auto-submit script is linked
 *   4. writes are audited as logout_settings_updated
 *   5. cleanup drops the AppSetting row so sibling suites see the default again
 */
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { ValidationPipe } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import 'reflect-metadata';
import { createIdpTestApp } from './support/idp-test-app.js';
import { ensureFixtureNamespaces } from './support/fixture-namespaces.js';
import { ensureFixtureClients, SALES_CLIENT } from './support/fixture-clients.js';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';
import { hashPassword } from '#common/utils/password.js';

const REDIRECT = SALES_CLIENT.redirect;
const RESOURCE = SALES_CLIENT.resource;
const POST_LOGOUT = SALES_CLIENT.postLogoutRedirect;
const ADMIN_PASSWORD = process.env.IDP_ADMIN_PASSWORD ?? 'admin';
const LOGIN_USER = 'logout-settings-e2e';
const LOGIN_PASS = 'logout-settings-pass-123';

function pkcePair(): { verifier: string; challenge: string } {
  const verifier = 'logout-e2e-verifier-0123456789abcdefghijklmnopqrstuvwxyz0123456789';
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

describe('Logout settings (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaProvider;
  let adminToken: string;

  beforeAll(async () => {
    app = await createIdpTestApp();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();

    prisma = app.get(PrismaProvider);
    await prisma.appSetting.deleteMany({ where: { key: 'logout.mode' } });

    const res = await request(app.getHttpServer())
      .post('/api/auth/admin-token')
      .send({ username: 'admin', password: ADMIN_PASSWORD });
    adminToken = res.body.token as string;

    await prisma.user.upsert({
      where: { username: LOGIN_USER },
      update: {},
      create: {
        source: 'local',
        username: LOGIN_USER,
        displayName: 'Logout Settings E2E',
        status: 'active',
        localCredential: { create: { passwordHash: await hashPassword(LOGIN_PASS) } },
      },
    });
    await ensureFixtureClients(prisma);
    await ensureFixtureNamespaces(prisma, LOGIN_USER, [SALES_CLIENT.namespace]);
  }, 90_000);

  afterAll(async () => {
    // Leave the DB as found — the mode is global and sibling suites share it.
    await prisma?.appSetting.deleteMany({ where: { key: 'logout.mode' } });
    await app?.close();
  });

  /** Full interaction login; returns the browser agent + the issued id_token. */
  async function loginThroughForm(): Promise<{ agent: ReturnType<typeof request.agent>; idToken: string }> {
    const { challenge, verifier } = pkcePair();
    const agent = request.agent(app.getHttpServer());
    const auth = await agent.get(
      `/oidc/auth?client_id=${SALES_CLIENT.clientId}&response_type=code&scope=${encodeURIComponent('openid offline_access')}` +
        `&prompt=consent&redirect_uri=${encodeURIComponent(REDIRECT)}&resource=${encodeURIComponent(RESOURCE)}` +
        `&code_challenge=${challenge}&code_challenge_method=S256&state=t&nonce=tn`,
    );
    expect(auth.status).toBe(303);
    const interactionUrl = new URL(auth.headers.location!, 'http://localhost:3000');
    await agent.get(interactionUrl.pathname + interactionUrl.search);
    const submit = await agent
      .post(interactionUrl.pathname + interactionUrl.search)
      .send({ username: LOGIN_USER, password: LOGIN_PASS });
    expect(submit.status).toBe(303);
    const resumeUrl = new URL(submit.headers.location!);
    const resume = await agent.get(resumeUrl.pathname + resumeUrl.search);
    expect(resume.status).toBe(303);
    const code = new URL(resume.headers.location!, REDIRECT).searchParams.get('code');
    expect(code).toBeTruthy();

    const basic = Buffer.from(`${SALES_CLIENT.clientId}:${SALES_CLIENT.clientSecret}`).toString('base64');
    const token = await request(app.getHttpServer())
      .post('/oidc/token')
      .set('authorization', `Basic ${basic}`)
      .type('form')
      .send({
        grant_type: 'authorization_code',
        code: code!,
        redirect_uri: REDIRECT,
        code_verifier: verifier,
        resource: RESOURCE,
      });
    expect(token.status).toBe(200);
    expect(token.body.id_token).toBeTruthy();
    return { agent, idToken: token.body.id_token as string };
  }

  function getSettings(): request.Test {
    return request(app.getHttpServer())
      .get('/api/logout/settings')
      .set('authorization', `Bearer ${adminToken}`);
  }

  function putSettings(body: unknown): request.Test {
    return request(app.getHttpServer())
      .put('/api/logout/settings')
      .set('authorization', `Bearer ${adminToken}`)
      .send(body as object);
  }

  it('serves the built-in default (all-apps) before any override', async () => {
    const res = await getSettings().expect(200);
    expect(res.body.mode).toBe('all-apps');
    expect(res.body.source).toBe('env');
  });

  it('requires the admin token and rejects unknown modes', async () => {
    await request(app.getHttpServer()).get('/api/logout/settings').expect(401);
    await request(app.getHttpServer())
      .put('/api/logout/settings')
      .send({ mode: 'choice' })
      .expect(401);
    await putSettings({ mode: 'nope' }).expect(400);
    // unchanged
    expect((await getSettings().expect(200)).body.mode).toBe('all-apps');
  });

  it('mode changes the logout page live (all-apps → one action, choice → both buttons)', async () => {
    const { agent, idToken } = await loginThroughForm();
    const endUrl =
      `/oidc/session/end?client_id=${SALES_CLIENT.clientId}` +
      `&post_logout_redirect_uri=${encodeURIComponent(POST_LOGOUT)}`;

    // default 'all-apps': single action, no stay option; without id_token_hint
    // there is no auto-submit script (logout-CSRF guard)
    const single = await agent.get(endUrl);
    expect(single.status).toBe(200);
    expect(single.text).toContain('op.logoutForm');
    expect(single.text).toMatch(/class="btn btn-yes"[^>]*name="logout" value="yes"/);
    expect(single.text).not.toMatch(/class="btn btn-no"/);
    expect(single.text).not.toContain('logout-page.js');

    // valid id_token_hint → auto-submit script is linked (the "please wait" hop)
    const auto = await agent.get(`${endUrl}&id_token_hint=${encodeURIComponent(idToken)}`);
    expect(auto.status).toBe(200);
    expect(auto.text).toMatch(/<script src="\/branding\/logout-page\.js\?v=[0-9a-f]{8}" defer><\/script>/);
    expect(auto.text).toMatch(/name="logout" value="yes"/);
    expect(auto.text).not.toMatch(/class="btn btn-no"/);

    // switch via the same admin API the console uses (no restart) → 'choice'
    const put = await putSettings({ mode: 'choice' }).expect(200);
    expect(put.body.mode).toBe('choice');
    expect(put.body.source).toBe('db');

    const choicePage = await agent.get(endUrl);
    expect(choicePage.status).toBe(200);
    expect(choicePage.text).toContain('op.logoutForm');
    expect(choicePage.text).toMatch(/class="btn btn-yes"[^>]*name="logout" value="yes"/);
    expect(choicePage.text).toMatch(/class="btn btn-no"/);
    expect(choicePage.text).not.toContain('logout-page.js');

    const script = await request(app.getHttpServer()).get('/branding/logout-page.js');
    expect(script.status).toBe(200);
    expect(script.text).toContain('op.logoutForm');
    expect(script.text).toContain("input.value = 'yes'");
    expect(script.text).toContain('form.submit()');

    // back to 'all-apps' → the stay branch is gone again
    await putSettings({ mode: 'all-apps' }).expect(200);
    const back = await agent.get(endUrl);
    expect(back.status).toBe(200);
    expect(back.text).not.toMatch(/class="btn btn-no"/);
  }, 120_000);

  it('writes are audited to the security trail', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/security/events?type=logout_settings_updated&limit=10')
      .set('authorization', `Bearer ${adminToken}`)
      .expect(200);
    const events = res.body as Array<{ type: string; detail: string }>;
    expect(events.length).toBeGreaterThan(0);
    expect(events[0]!.detail).toContain('"mode":"all-apps"');
  });
});
