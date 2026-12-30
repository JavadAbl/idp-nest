/**
 * Scope widening e2e (docs/06 scopes).
 *
 * A client's own namespace is its DEFAULT claim set — no admin action, no
 * scope request needed. An admin-assigned scope is a WIDENING permission the
 * client exercises by requesting the scope's NAME (scope=...<name>). This
 * suite proves:
 *
 * 1. default: HR fixture-client tokens carry hr.* claims only, even with no
 *    scope request and sales grants held by the user
 * 2. widening: an assigned scope's services are ADDED when requested —
 *    scope 'combined' (hr,sales) assigned to the HR client ⇒ scope=...combined
 *    carries hr.* AND sales.* (token still aud-bound to /rs/hr)
 * 3. assignment is required: requesting a scope the client is NOT assigned
 *    fails the authorization request with invalid_scope
 * 4. widening survives refresh (the RT carries the scope; the refreshed AT
 *    re-derives claims from it)
 * 5. unassignment applies to the next token
 * 6. scope CRUD + binding rules (delete refuses while clients are bound)
 *
 * Everything real except nothing: Prisma, the admin API, the OIDC
 * interaction login and the token endpoint all run in-process.
 */
import request from 'supertest';
import { INestApplication } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { decodeJwt } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import 'reflect-metadata';
import { createIdpTestApp } from './support/idp-test-app.js';
import { ensureFixtureNamespaces } from './support/fixture-namespaces.js';
import { ensureFixtureCatalog } from './support/fixture-catalog.js';
import { ensureFixtureClients, HR_CLIENT, SALES_CLIENT } from './support/fixture-clients.js';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';
import { hashPassword } from '#common/utils/password.js';

const IDP = 'http://localhost:3000';
const REDIRECT = HR_CLIENT.callback;
const RESOURCE = HR_CLIENT.resource;
const ADMIN_PASSWORD = process.env.IDP_ADMIN_PASSWORD ?? 'admin';

const LOGIN_USER = 'scope-e2e-user';
const LOGIN_PASS = 'scope-e2e-pass-123';

/** Deterministic PKCE pair so the code exchange actually succeeds. */
function pkcePair() {
  const verifier = 'scope-e2e-verifier-0123456789abcdefghijklmnopqrstuvwxyz0123456789';
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

describe('Claim scopes (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaProvider;
  let adminToken: string;

  /**
   * Full interaction login with an explicit scope request; returns the token
   * response (status + body) so tests can assert both failure (invalid_scope
   * on the authorize leg) and the granted scope on success.
   */
  async function login(
    username: string,
    password: string,
    resource: string,
    scope = 'openid',
  ): Promise<{ status: number; accessToken?: string; refreshToken?: string; tokenBody?: Record<string, unknown> }> {
    const { verifier, challenge } = pkcePair();
    const agent = request.agent(app.getHttpServer());
    const auth = await agent.get(
      `/oidc/auth?client_id=${HR_CLIENT.clientId}&response_type=code&scope=${encodeURIComponent(scope)}` +
        `&redirect_uri=${encodeURIComponent(REDIRECT)}&resource=${encodeURIComponent(resource)}` +
        `&code_challenge=${challenge}&code_challenge_method=S256&state=scope&nonce=scope-nonce&prompt=consent`,
    );
    // invalid_scope is served as a DIRECT 400 on the authorize leg (not a
    // redirect — oidc-provider renders its error page before the interaction
    // starts). That IS the observable contract surface for an unassigned
    // claim-scope request.
    if (auth.status === 400) {
      // the default error page renders <pre><strong>error</strong>: NAME<pre>…
      const error = String(auth.text).match(/<strong>error<\/strong>:\s*([^<\s]+)/)?.[1] ?? auth.body?.error;
      return { status: 400, tokenBody: { error } };
    }
    if (auth.status !== 303) return { status: auth.status };
    const interactionUrl = new URL(auth.headers.location, IDP);
    await agent.get(interactionUrl.pathname + interactionUrl.search);
    const submit = await agent
      .post(interactionUrl.pathname + interactionUrl.search)
      .send({ username, password });
    if (submit.status !== 303) return { status: submit.status };
    const resumeUrl = new URL(submit.headers.location!);
    const resume = await agent.get(resumeUrl.pathname + resumeUrl.search);
    if (resume.status !== 303) return { status: resume.status };
    const callback = new URL(resume.headers.location, REDIRECT);
    const code = callback.searchParams.get('code');
    if (!code) return { status: 500 };

    const basic = Buffer.from(`${HR_CLIENT.clientId}:${HR_CLIENT.clientSecret}`).toString('base64');
    const token = await request(app.getHttpServer())
      .post('/oidc/token')
      .set('authorization', `Basic ${basic}`)
      .type('form')
      .send({
        grant_type: 'authorization_code',
        code,
        redirect_uri: REDIRECT,
        code_verifier: verifier,
        resource,
      });
    if (token.status !== 200) return { status: token.status, tokenBody: token.body as Record<string, unknown> };
    const body = token.body as { access_token: string; refresh_token?: string };
    return { status: 200, accessToken: body.access_token, refreshToken: body.refresh_token, tokenBody: body };
  }

  const admin = (method: 'get' | 'post' | 'patch' | 'delete', path: string, body?: unknown) =>
    body !== undefined
      ? request(app.getHttpServer())[method](path).set('authorization', `Bearer ${adminToken}`).send(body)
      : request(app.getHttpServer())[method](path).set('authorization', `Bearer ${adminToken}`);

  /** claims[] from a JWT access token (empty array when absent). */
  const claimsOf = (jwt?: string) => (decodeJwt(jwt!) as { claims?: string[] }).claims ?? [];

  beforeAll(async () => {
    app = await createIdpTestApp();
    await app.init();
    prisma = app.get(PrismaProvider);

    // The seed no longer writes catalog rows or test clients (services
    // declare their own catalogs over the broker) — the suites must ensure
    // the keys and fixture clients exist before any grant/mint touches them.
    await ensureFixtureCatalog(prisma);
    await ensureFixtureClients(prisma);

    // Env-admin bootstrap (no DB row — docs/10 auth model)
    const res = await request(app.getHttpServer())
      .post('/api/auth/admin-token')
      .send({ username: 'admin', password: ADMIN_PASSWORD });
    adminToken = res.body.token as string;
    expect(adminToken).toBeTruthy();

    // Idempotency: a previous run may have left rows behind (this suite
    // shares the IdP database with every other spec). ScopeService rows reference the
    // scope, so delete them first or the FK rejects the scope delete.
    await prisma.oidcClient.deleteMany({ where: { clientId: 'e2e-scoped-client' } });
    for (const name of ['e2e-combined', 'e2e-reports', 'e2e-crud']) {
      await prisma.scopeService.deleteMany({ where: { scope: { name } } });
      await prisma.scope.deleteMany({ where: { name } });
    }

    // The widening fixtures: the HR client gets these scopes ASSIGNED by the
    // tests below (M:N). Created here (not in a test) so `-t` filtered runs
    // see them too.
    await prisma.scope.create({
      data: {
        name: 'e2e-combined',
        description: 'hr + sales bundle',
        services: { create: [{ service: 'hr' }, { service: 'sales' }] },
      },
    });
    await prisma.scope.create({
      data: {
        name: 'e2e-reports',
        description: 'reports bundle',
        services: { create: [{ service: 'reports' }] },
      },
    });

    // Local login subject carrying BOTH hr.* and sales.* grants — the HR
    // client must default to hr.* only and only widen by request.
    await prisma.user.upsert({
      where: { username: LOGIN_USER },
      update: {},
      create: {
        source: 'local',
        username: LOGIN_USER,
        displayName: 'Scope E2E',
        status: 'active',
        localCredential: { create: { passwordHash: await hashPassword(LOGIN_PASS) } },
      },
    });
    // Namespace login gate (docs/06): logins here are against the HR client;
    // the user also holds sales+reports GRANTS, which must only travel when
    // a scope widens — grants without membership would be dropped by the
    // mint-time filter, so give the user those namespaces too.
    await ensureFixtureNamespaces(prisma, LOGIN_USER, [HR_CLIENT.namespace, SALES_CLIENT.namespace, 'reports']);
    const user = await prisma.user.findUniqueOrThrow({ where: { username: LOGIN_USER } });
    for (const key of ['hr', 'sales', 'reports', 'hr.employees.list', 'sales.deals.list', 'reports.dashboard.view']) {
      await prisma.grant.upsert({
        where: { userId_claimKey: { userId: user.id, claimKey: key } },
        update: {},
        create: { userId: user.id, claimKey: key, grantedBy: 'seed' },
      });
    }
  });

  afterAll(async () => {
    await app.close();
  });

  it('scope CRUD: create, list, update services, delete refuses while bound', async () => {
    const create = await request(app.getHttpServer())
      .post('/api/Scopes')
      .set('authorization', `Bearer ${adminToken}`)
      .send({ name: 'e2e-crud', description: 'CRUD lifecycle', services: ['hr', 'sales'] });
    expect(create.status).toBe(201);
    const scope = create.body as { id: string; services: string[] };
    expect(scope.services).toEqual(['hr', 'sales']);

    const list = await request(app.getHttpServer())
      .get('/api/Scopes?pageSize=100')
      .set('authorization', `Bearer ${adminToken}`);
    expect(list.status).toBe(200);
    expect((list.body.items as Array<{ name: string }>).some((s) => s.name === 'e2e-crud')).toBe(true);

    // reject a non-bare namespace
    const bad = await request(app.getHttpServer())
      .post('/api/Scopes')
      .set('authorization', `Bearer ${adminToken}`)
      .send({ name: 'e2e-bad', services: ['hr.employees'] });
    expect(bad.status).toBe(400);

    // update: drop sales from the bundle
    const update = await request(app.getHttpServer())
      .patch(`/api/Scopes/${scope.id}`)
      .set('authorization', `Bearer ${adminToken}`)
      .send({ services: ['hr'] });
    expect(update.status).toBe(200);
    expect((update.body as { services: string[] }).services).toEqual(['hr']);

    // delete refuses while a client is bound — bind a throwaway client first
    const client = await request(app.getHttpServer())
      .post('/api/Clients')
      .set('authorization', `Bearer ${adminToken}`)
      .send({
        clientId: 'e2e-scoped-client',
        clientName: 'E2E Scoped',
        serviceNamespace: 'e2e-scoped-ns',
        redirectUris: ['http://localhost:4100/callback'],
        scopeIds: [scope.id],
      });
    expect(client.status).toBe(201);

    // namespaces endpoint: union of client namespaces + catalog services,
    // tagged with origin (sales/hr come from the seeded clients AND catalog)
    const namespaces = await request(app.getHttpServer())
      .get('/api/Scopes/namespaces')
      .set('authorization', `Bearer ${adminToken}`);
    expect(namespaces.status).toBe(200);
    const ns = namespaces.body as Array<{ service: string; clients: string[]; inCatalog: boolean }>;
    const salesNs = ns.find((x) => x.service === 'sales');
    expect(salesNs).toMatchObject({ clients: [SALES_CLIENT.clientId], inCatalog: true });
    // the throwaway client's namespace exists too (client origin, no catalog)
    expect(ns.find((x) => x.service === 'e2e-scoped-ns')).toMatchObject({ clients: ['e2e-scoped-client'], inCatalog: false });

    const delBound = await request(app.getHttpServer())
      .delete(`/api/Scopes/${scope.id}`)
      .set('authorization', `Bearer ${adminToken}`);
    expect(delBound.status).toBe(400);

    // unassign (empty array clears all) → delete succeeds
    const unbind = await request(app.getHttpServer())
      .patch(`/api/Clients/${(client.body as { id: string }).id}`)
      .set('authorization', `Bearer ${adminToken}`)
      .send({ scopeIds: [] });
    expect(unbind.status).toBe(200);
    const del = await request(app.getHttpServer())
      .delete(`/api/Scopes/${scope.id}`)
      .set('authorization', `Bearer ${adminToken}`);
    expect(del.status).toBeGreaterThanOrEqual(200);
    expect(del.status).toBeLessThan(300);

    // cleanup the throwaway client
    await prisma.oidcClient.deleteMany({ where: { clientId: 'e2e-scoped-client' } });
  });

  it('default: own namespace claims with no scope request — sales grants never leak', async () => {
    const res = await login(LOGIN_USER, LOGIN_PASS, RESOURCE);
    expect(res.status).toBe(200);
    const claims = claimsOf(res.accessToken);
    expect(claims).toContain('hr');
    expect(claims).toContain('hr.employees.list');
    expect(claims.some((c) => c.startsWith('sales'))).toBe(false);
  });

  it('assigned but unrequested: the scope adds nothing by itself', async () => {
    const hrClient = await prisma.oidcClient.findUniqueOrThrow({ where: { clientId: HR_CLIENT.clientId } });
    const combined = await prisma.scope.findUniqueOrThrow({ where: { name: 'e2e-combined' } });
    await admin('patch', `/api/Clients/${hrClient.id}`, { scopeIds: [combined.id] }).expect(200);

    // Plain openid request: assignment alone must not widen.
    const res = await login(LOGIN_USER, LOGIN_PASS, RESOURCE, 'openid');
    expect(res.status).toBe(200);
    const claims = claimsOf(res.accessToken);
    expect(claims).toContain('hr');
    expect(claims.some((c) => c.startsWith('sales'))).toBe(false);

    // restore for the next test
    await admin('patch', `/api/Clients/${hrClient.id}`, { scopeIds: [] }).expect(200);
  });

  it('widening: requesting the ASSIGNED scope adds its services — and survives refresh', async () => {
    const hrClient = await prisma.oidcClient.findUniqueOrThrow({ where: { clientId: HR_CLIENT.clientId } });
    const combined = await prisma.scope.findUniqueOrThrow({ where: { name: 'e2e-combined' } });
    await admin('patch', `/api/Clients/${hrClient.id}`, { scopeIds: [combined.id] }).expect(200);

    const res = await login(LOGIN_USER, LOGIN_PASS, RESOURCE, 'openid offline_access e2e-combined');
    expect(res.status).toBe(200);
    const claims = claimsOf(res.accessToken);
    // own namespace still travels…
    expect(claims).toContain('hr');
    expect(claims).toContain('hr.employees.list');
    // …and the scope's services are ADDED (the widening)
    expect(claims).toContain('sales');
    expect(claims).toContain('sales.deals.list');
    // the token's scope claim carries the exercised scope name
    const scopeClaim = (decodeJwt(res.accessToken!) as { scope?: string }).scope ?? '';
    expect(scopeClaim.split(' ')).toContain('e2e-combined');

    // refresh: the RT carries the granted scope; the refreshed AT must keep
    // the widened claim set without a new authorization request.
    expect(res.refreshToken).toBeTruthy();
    const basic = Buffer.from(`${HR_CLIENT.clientId}:${HR_CLIENT.clientSecret}`).toString('base64');
    const refreshed = await request(app.getHttpServer())
      .post('/oidc/token')
      .set('authorization', `Basic ${basic}`)
      .type('form')
      .send({
        grant_type: 'refresh_token',
        refresh_token: res.refreshToken,
        resource: RESOURCE,
      });
    expect(refreshed.status).toBe(200);
    const rt = refreshed.body as { access_token: string };
    const refreshedClaims = claimsOf(rt.access_token);
    expect(refreshedClaims).toContain('hr');
    expect(refreshedClaims).toContain('sales');
    expect(refreshedClaims).toContain('sales.deals.list');

    // restore: unassign for the next test
    await admin('patch', `/api/Clients/${hrClient.id}`, { scopeIds: [] }).expect(200);
  });

  it('unassigned scope requested: rejected with invalid_scope on the authorize leg', async () => {
    // HR client has NO scope assigned now (restored above) — 'e2e-combined'
    // must not be requestable. Also proves a bogus name fails the same way.
    for (const bogus of ['e2e-combined', 'no-such-scope']) {
      const res = await login(LOGIN_USER, LOGIN_PASS, RESOURCE, `openid ${bogus}`);
      expect(res.status).toBe(400);
      expect((res.tokenBody as { error?: string }).error).toBe('invalid_scope');
    }
  });

  it('unassignment applies to the NEXT token: the same scope request now fails', async () => {
    const hrClient = await prisma.oidcClient.findUniqueOrThrow({ where: { clientId: HR_CLIENT.clientId } });
    const combined = await prisma.scope.findUniqueOrThrow({ where: { name: 'e2e-combined' } });
    await admin('patch', `/api/Clients/${hrClient.id}`, { scopeIds: [combined.id] }).expect(200);

    // works while assigned…
    const ok = await login(LOGIN_USER, LOGIN_PASS, RESOURCE, 'openid e2e-combined');
    expect(ok.status).toBe(200);
    expect(claimsOf(ok.accessToken)).toContain('sales');

    // …unassign, and the very same request is rejected
    await admin('patch', `/api/Clients/${hrClient.id}`, { scopeIds: [] }).expect(200);
    const rejected = await login(LOGIN_USER, LOGIN_PASS, RESOURCE, 'openid e2e-combined');
    expect(rejected.status).toBe(400);
    expect((rejected.tokenBody as { error?: string }).error).toBe('invalid_scope');
  });

  it('live edit: adding a service to the scope releases its claims on the next token', async () => {
    const hrClient = await prisma.oidcClient.findUniqueOrThrow({ where: { clientId: HR_CLIENT.clientId } });
    const combined = await prisma.scope.findUniqueOrThrow({ where: { name: 'e2e-combined' } });
    await admin('patch', `/api/Clients/${hrClient.id}`, { scopeIds: [combined.id] }).expect(200);

    // Baseline: combined = (hr, sales) — widened token carries both.
    const before = await login(LOGIN_USER, LOGIN_PASS, RESOURCE, 'openid e2e-combined');
    expect(before.status).toBe(200);
    expect(claimsOf(before.accessToken)).toContain('sales');

    // Drop sales from the bundle: the SAME request must stop carrying it.
    await admin('patch', `/api/Scopes/${combined.id}`, { services: ['hr'] }).expect(200);
    const after = await login(LOGIN_USER, LOGIN_PASS, RESOURCE, 'openid e2e-combined');
    expect(after.status).toBe(200);
    const claims = claimsOf(after.accessToken);
    expect(claims).toContain('hr');
    expect(claims.some((c) => c.startsWith('sales'))).toBe(false);

    // restore fixture state: HR client unassigned, combined back to (hr, sales)
    await admin('patch', `/api/Scopes/${combined.id}`, { services: ['hr', 'sales'] }).expect(200);
    await admin('patch', `/api/Clients/${hrClient.id}`, { scopeIds: [] }).expect(200);
  });

  it('M:N union: BOTH assigned scopes requested → namespaces union (hr ∪ sales ∪ reports)', async () => {
    const hrClient = await prisma.oidcClient.findUniqueOrThrow({ where: { clientId: HR_CLIENT.clientId } });
    const combined = await prisma.scope.findUniqueOrThrow({ where: { name: 'e2e-combined' } });
    const reports = await prisma.scope.findUniqueOrThrow({ where: { name: 'e2e-reports' } });
    // assign BOTH scopes (M:N)
    await admin('patch', `/api/Clients/${hrClient.id}`, { scopeIds: [combined.id, reports.id] }).expect(200);

    const res = await login(LOGIN_USER, LOGIN_PASS, RESOURCE, 'openid e2e-combined e2e-reports');
    expect(res.status).toBe(200);
    const claims = claimsOf(res.accessToken);
    // own namespace + e2e-combined's services + e2e-reports' services — UNION
    expect(claims).toContain('hr');
    expect(claims).toContain('hr.employees.list');
    expect(claims).toContain('sales');
    expect(claims).toContain('sales.deals.list');
    expect(claims).toContain('reports');
    expect(claims).toContain('reports.dashboard.view');
    // the AT's scope claim carries BOTH exercised names
    const scopeClaim = (decodeJwt(res.accessToken!) as { scope?: string }).scope ?? '';
    expect(scopeClaim.split(' ')).toContain('e2e-combined');
    expect(scopeClaim.split(' ')).toContain('e2e-reports');

    // restore: unassign everything
    await admin('patch', `/api/Clients/${hrClient.id}`, { scopeIds: [] }).expect(200);
  });

  it('M:N subset: assigned two, requested ONE → only that scope widens', async () => {
    const hrClient = await prisma.oidcClient.findUniqueOrThrow({ where: { clientId: HR_CLIENT.clientId } });
    const combined = await prisma.scope.findUniqueOrThrow({ where: { name: 'e2e-combined' } });
    const reports = await prisma.scope.findUniqueOrThrow({ where: { name: 'e2e-reports' } });
    await admin('patch', `/api/Clients/${hrClient.id}`, { scopeIds: [combined.id, reports.id] }).expect(200);

    // request only e2e-reports: sales.* must NOT leak even though
    // e2e-combined is also assigned — the client picks its subset.
    const res = await login(LOGIN_USER, LOGIN_PASS, RESOURCE, 'openid e2e-reports');
    expect(res.status).toBe(200);
    const claims = claimsOf(res.accessToken);
    expect(claims).toContain('hr'); // own namespace always travels
    expect(claims).toContain('reports');
    expect(claims).toContain('reports.dashboard.view');
    expect(claims.some((c) => c.startsWith('sales'))).toBe(false);

    // restore: unassign everything
    await admin('patch', `/api/Clients/${hrClient.id}`, { scopeIds: [] }).expect(200);
  });

  it('M:N zero scopes: own-namespace claims only — the default needs no assignment', async () => {
    const hrClient = await prisma.oidcClient.findUniqueOrThrow({ where: { clientId: HR_CLIENT.clientId } });
    await admin('patch', `/api/Clients/${hrClient.id}`, { scopeIds: [] }).expect(200);

    const res = await login(LOGIN_USER, LOGIN_PASS, RESOURCE, 'openid');
    expect(res.status).toBe(200);
    const claims = claimsOf(res.accessToken);
    expect(claims).toContain('hr');
    expect(claims).toContain('hr.employees.list');
    expect(claims.some((c) => c.startsWith('sales'))).toBe(false);
    expect(claims.some((c) => c.startsWith('reports'))).toBe(false);
  });
});
