/**
 * Scope isolation e2e (docs/06 scopes).
 *
 * A scope is a named bundle of service namespaces bound to a client; the
 * client's tokens must then carry ONLY claims from those services — no
 * matter what else the user is granted, and no matter which resource the
 * token is for. This suite proves:
 *
 * 1. an hr-scoped client never mints sales.* claims (user has both)
 * 2. fail-closed: a client with NO scope gets no claims at all
 * 3. the gate follows live edits: removing a service from the scope strips
 *    the next token; adding one releases it
 * 4. scope CRUD + binding rules (delete refuses while clients are bound)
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
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';
import { hashPassword } from '#common/utils/password.js';

const IDP = 'http://localhost:3000';
const REDIRECT = 'http://localhost:4100/callback';
const RESOURCE = 'http://localhost:3000/rs/hr';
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

  /** Full interaction login; returns the access token JWT for the resource. */
  async function login(
    username: string,
    password: string,
    resource: string,
  ): Promise<{ status: number; accessToken?: string }> {
    const { verifier, challenge } = pkcePair();
    const agent = request.agent(app.getHttpServer());
    const auth = await agent.get(
      `/oidc/auth?client_id=hr-portal&response_type=code&scope=openid` +
        `&redirect_uri=${encodeURIComponent(REDIRECT)}&resource=${encodeURIComponent(resource)}` +
        `&code_challenge=${challenge}&code_challenge_method=S256&state=scope&nonce=scope-nonce`,
    );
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

    const basic = Buffer.from('hr-portal:hr-secret').toString('base64');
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
    if (token.status !== 200) return { status: token.status };
    return { status: 200, accessToken: (token.body as { access_token: string }).access_token };
  }

  const admin = (method: 'get' | 'post' | 'patch' | 'delete', path: string, body?: unknown) =>
    body !== undefined
      ? request(app.getHttpServer())[method](`/api${path}`).set('authorization', `Bearer ${adminToken}`).send(body)
      : request(app.getHttpServer())[method](`/api${path}`).set('authorization', `Bearer ${adminToken}`);

  beforeAll(async () => {
    app = await createIdpTestApp();
    await app.init();
    prisma = app.get(PrismaProvider);

    // Env-admin bootstrap (no DB row — docs/10 auth model)
    const res = await request(app.getHttpServer())
      .post('/api/auth/admin-token')
      .send({ username: 'admin', password: ADMIN_PASSWORD });
    adminToken = res.body.token as string;
    expect(adminToken).toBeTruthy();

    // Idempotency: a previous run may have left rows behind (this suite
    // shares dev.db with every other spec). ScopeService rows reference the
    // scope, so delete them first or the FK rejects the scope delete.
    await prisma.oidcClient.deleteMany({ where: { clientId: 'e2e-scoped-client' } });
    await prisma.scopeService.deleteMany({ where: { scope: { name: 'e2e-combined' } } });
    await prisma.scope.deleteMany({ where: { name: 'e2e-combined' } });

    // Local login subject carrying BOTH hr.* and sales.* grants — the scope
    // must drop sales.* from hr-portal tokens.
    await prisma.user.upsert({
      where: { username: LOGIN_USER },
      update: {},
      create: {
        source: 'local',
        username: LOGIN_USER,
        displayName: 'Scope E2E',
        status: 'active',
        localCredential: { create: { passwordHash: await hashPassword(LOGIN_PASS), mustChangePw: false } },
      },
    });
    const user = await prisma.user.findUniqueOrThrow({ where: { username: LOGIN_USER } });
    for (const key of ['hr', 'sales', 'hr.employees.list', 'sales.deals.list']) {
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
      .send({ name: 'e2e-combined', description: 'hr + sales bundle', services: ['hr', 'sales'] });
    expect(create.status).toBe(201);
    const scope = create.body as { id: string; services: string[] };
    expect(scope.services).toEqual(['hr', 'sales']);

    const list = await request(app.getHttpServer())
      .get('/api/Scopes')
      .set('authorization', `Bearer ${adminToken}`);
    expect(list.status).toBe(200);
    expect((list.body as Array<{ name: string }>).some((s) => s.name === 'e2e-combined')).toBe(true);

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
        scopeId: scope.id,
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
    expect(salesNs).toMatchObject({ clients: ['sales-portal'], inCatalog: true });
    // the throwaway client's namespace exists too (client origin, no catalog)
    expect(ns.find((x) => x.service === 'e2e-scoped-ns')).toMatchObject({ clients: ['e2e-scoped-client'], inCatalog: false });

    const delBound = await request(app.getHttpServer())
      .delete(`/api/Scopes/${scope.id}`)
      .set('authorization', `Bearer ${adminToken}`);
    expect(delBound.status).toBe(400);

    // unbind → delete succeeds
    const unbind = await request(app.getHttpServer())
      .patch(`/api/Clients/${(client.body as { id: string }).id}`)
      .set('authorization', `Bearer ${adminToken}`)
      .send({ scopeId: null });
    expect(unbind.status).toBe(200);
    const del = await request(app.getHttpServer())
      .delete(`/api/Scopes/${scope.id}`)
      .set('authorization', `Bearer ${adminToken}`);
    expect(del.status).toBeGreaterThanOrEqual(200);
    expect(del.status).toBeLessThan(300);

    // cleanup the throwaway client
    await prisma.oidcClient.deleteMany({ where: { clientId: 'e2e-scoped-client' } });
  });

  it('hr-portal (hr scope): token carries hr claims, sales grants never leak', async () => {
    const res = await login(LOGIN_USER, LOGIN_PASS, RESOURCE);
    expect(res.status).toBe(200);
    const claims = (decodeJwt(res.accessToken!) as { claims?: string[] }).claims ?? [];
    expect(claims).toContain('hr');
    expect(claims).toContain('hr.employees.list');
    expect(claims.some((c) => c.startsWith('sales'))).toBe(false);
  });

  it('fail-closed: unbinding the scope strips ALL claims from the next token', async () => {
    const hrClient = await prisma.oidcClient.findUniqueOrThrow({ where: { clientId: 'hr-portal' } });
    await request(app.getHttpServer())
      .patch(`/api/Clients/${hrClient.id}`)
      .set('authorization', `Bearer ${adminToken}`)
      .send({ scopeId: null })
      .expect(200);

    const res = await login(LOGIN_USER, LOGIN_PASS, RESOURCE);
    expect(res.status).toBe(200);
    const claims = (decodeJwt(res.accessToken!) as { claims?: string[] }).claims ?? [];
    expect(claims).toEqual([]);

    // restore for the next test
    const hrScope = await prisma.scope.findUniqueOrThrow({ where: { name: 'hr' } });
    await request(app.getHttpServer())
      .patch(`/api/Clients/${hrClient.id}`)
      .set('authorization', `Bearer ${adminToken}`)
      .send({ scopeId: hrScope.id })
      .expect(200);
  });

  it('live edit: adding a service to the scope releases its claims on the next token', async () => {
    const SALES_RESOURCE = 'http://localhost:3000/rs/sales';

    // Baseline: hr scope has no 'sales' — a SALES-resource token from this
    // client gets NO claims even though the user holds sales grants.
    const before = await login(LOGIN_USER, LOGIN_PASS, SALES_RESOURCE);
    expect(before.status).toBe(200);
    expect(((decodeJwt(before.accessToken!) as { claims?: string[] }).claims ?? [])).toEqual([]);

    const hrScope = await prisma.scope.findUniqueOrThrow({ where: { name: 'hr' } });
    await request(app.getHttpServer())
      .patch(`/api/Scopes/${hrScope.id}`)
      .set('authorization', `Bearer ${adminToken}`)
      .send({ services: ['hr', 'sales'] })
      .expect(200);

    // Now the same request releases the sales grants.
    const after = await login(LOGIN_USER, LOGIN_PASS, SALES_RESOURCE);
    expect(after.status).toBe(200);
    const claims = (decodeJwt(after.accessToken!) as { claims?: string[] }).claims ?? [];
    expect(claims).toContain('sales');
    expect(claims).toContain('sales.deals.list');

    // And the hr-resource token is unchanged (aud-bound to hr).
    const hrToken = await login(LOGIN_USER, LOGIN_PASS, RESOURCE);
    expect(hrToken.status).toBe(200);
    const hrClaims = (decodeJwt(hrToken.accessToken!) as { claims?: string[] }).claims ?? [];
    expect(hrClaims.some((c) => c.startsWith('sales'))).toBe(false);
    expect(hrClaims).toContain('hr');

    // restore the seed state: hr only
    await request(app.getHttpServer())
      .patch(`/api/Scopes/${hrScope.id}`)
      .set('authorization', `Bearer ${adminToken}`)
      .send({ services: ['hr'] })
      .expect(200);
  });
});
