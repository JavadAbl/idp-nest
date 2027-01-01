/**
 * Claims reduction e2e (docs/04): a token carries the MINIMAL equivalent
 * claim set for the user's effective grants. When the effective union (direct
 * direct grants ∪ role claims ∪ group claims ∪ group role claims) covers every approved action of a
 * controller, the token carries `service.controller`; when it covers every
 * approved controller of a service, the token carries `service`. Incomplete
 * coverage stays as individual keys — never invent coverage.
 *
 * Covers every mutation source through the live mint path:
 * 1. direct admin grants: all actions → controller key; all controllers → service
 * 2. partial coverage (all but one action) stays individual
 * 3. role-sourced full coverage collapses
 * 4. cross-source union (direct + role) completing a controller collapses
 * 5. local-group claim patterns collapse without copying into Grant rows
 * 6. trusted-client /svc replace-exact write collapses
 * 7. a wildcard claim covers actions deployed AFTER the collapse (hasClaim)
 *
 * Everything runs in-process against the real Prisma DB, admin API, OIDC
 * interaction and token endpoint.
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
import { hasClaim } from '#common/utils/claims.js';

const IDP = 'http://localhost:3000';
const ADMIN_PASSWORD = process.env.IDP_ADMIN_PASSWORD ?? 'admin';

const CLIENT_ID = 'e2e-collapse-client';
const CLIENT_SECRET = 'e2e-collapse-secret';
const NAMESPACE = 'collapsedemo';
const REDIRECT = 'http://localhost:4300/callback';
const RESOURCE = `http://localhost:3000/rs/${NAMESPACE}`;
const BASIC = Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64');

const USER = 'collapse-e2e-user';
const PASS = 'collapse-e2e-pass-123';

const DEMO_ACTIONS = ['create', 'delete', 'read', 'update'];
const DEMO_ALL = DEMO_ACTIONS.map((a) => `${NAMESPACE}.demo.${a}`);
const BILLING_ALL = [`${NAMESPACE}.billing.list`, `${NAMESPACE}.billing.get`];

interface CatalogRow {
  key: string;
  service: string;
  controller: string;
  action: string;
  title: string;
  status: string;
  source: string;
  registeredBy: string;
  registeredAt: Date;
}

const CATALOG_ROWS: CatalogRow[] = [
  ...DEMO_ALL.map((key) => ({
    key,
    service: NAMESPACE,
    controller: 'demo',
    action: key.split('.')[2]!,
    title: `demo ${key.split('.')[2]}`,
    status: 'approved',
    source: 'admin',
    registeredBy: 'e2e-fixture',
    registeredAt: new Date(),
  })),
  ...BILLING_ALL.map((key) => ({
    key,
    service: NAMESPACE,
    controller: 'billing',
    action: key.split('.')[2]!,
    title: `billing ${key.split('.')[2]}`,
    status: 'approved',
    source: 'admin',
    registeredBy: 'e2e-fixture',
    registeredAt: new Date(),
  })),
];

describe('Claims reduction at mint (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaProvider;
  let adminToken: string;
  let userId: string;
  let clientRowId: string;

  function pkcePair() {
    const verifier = 'collapse-e2e-verifier-0123456789abcdefghijklmnopqrstuvwxyz0123456789';
    return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
  }

  async function login(): Promise<string> {
    const { verifier, challenge } = pkcePair();
    const agent = request.agent(app.getHttpServer());
    const auth = await agent.get(
      `/oidc/auth?client_id=${CLIENT_ID}&response_type=code&scope=openid` +
        `&redirect_uri=${encodeURIComponent(REDIRECT)}&resource=${encodeURIComponent(RESOURCE)}` +
        `&code_challenge=${challenge}&code_challenge_method=S256&state=collapse&nonce=collapse-nonce`,
    );
    expect(auth.status).toBe(303);
    const interactionUrl = new URL(auth.headers.location, IDP);
    await agent.get(interactionUrl.pathname + interactionUrl.search);
    const submit = await agent
      .post(interactionUrl.pathname + interactionUrl.search)
      .send({ username: USER, password: PASS });
    expect(submit.status).toBe(303);
    const resumeUrl = new URL(submit.headers.location!).pathname + new URL(submit.headers.location!).search;
    const resume = await agent.get(resumeUrl);
    expect(resume.status).toBe(303);
    const callback = new URL(resume.headers.location, REDIRECT);
    const code = callback.searchParams.get('code');
    expect(code).toBeTruthy();
    const token = await request(app.getHttpServer())
      .post('/oidc/token')
      .set('authorization', `Basic ${BASIC}`)
      .type('form')
      .send({
        grant_type: 'authorization_code',
        code: code!,
        redirect_uri: REDIRECT,
        code_verifier: verifier,
        resource: RESOURCE,
      });
    expect(token.status).toBe(200);
    return (token.body as { access_token: string }).access_token;
  }

  const claimsOf = (jwt?: string) =>
    ((decodeJwt(jwt!) as { claims?: string[] }).claims ?? []).slice().sort();

  const admin = (method: 'get' | 'post' | 'patch' | 'put' | 'delete', path: string, body?: unknown) =>
    body !== undefined
      ? request(app.getHttpServer())[method](path).set('authorization', `Bearer ${adminToken}`).send(body)
      : request(app.getHttpServer())[method](path).set('authorization', `Bearer ${adminToken}`);

  const setDirect = (claimKeys: string[]) =>
    admin('put', `/api/users/${userId}/claims/direct/${NAMESPACE}`, { claimKeys }).expect(200);

  async function clearGrants() {
    await prisma.grant.deleteMany({ where: { userId } });
    await prisma.userRole.deleteMany({ where: { userId } });
    await prisma.roleClaim.deleteMany({ where: { role: { name: 'collapse-e2e-role' } } });
    await prisma.role.deleteMany({ where: { name: 'collapse-e2e-role' } });
    await prisma.adGroup.deleteMany({
      where: { groupKey: { in: ['collapse-e2e-group', 'collapse-e2e-group (local)'] } },
    });
  }

  beforeAll(async () => {
    app = await createIdpTestApp();
    await app.init();
    prisma = app.get(PrismaProvider);

    const adminRes = await request(app.getHttpServer())
      .post('/api/auth/admin-token')
      .send({ username: 'admin', password: ADMIN_PASSWORD });
    adminToken = adminRes.body.token as string;
    expect(adminToken).toBeTruthy();

    // Isolated client + catalog + membership + user for this suite.
    await prisma.oidcClient.deleteMany({ where: { clientId: CLIENT_ID } });
    const client = await prisma.oidcClient.create({
      data: {
        clientId: CLIENT_ID,
        clientName: 'E2E Collapse Client',
        clientSecret: CLIENT_SECRET,
        redirectUris: JSON.stringify([REDIRECT]),
        serviceNamespace: NAMESPACE,
        trusted: true,
      },
    });
    clientRowId = client.id;

    for (const row of CATALOG_ROWS) {
      await prisma.claimCatalogEntry.upsert({ where: { key: row.key }, update: row, create: row });
    }

    const passwordHash = await hashPassword(PASS);
    const existing = await prisma.user.findUnique({ where: { username: USER } });
    if (existing) {
      userId = existing.id;
      await prisma.user.update({ where: { id: existing.id }, data: { status: 'active' } });
      await prisma.session.deleteMany({ where: { userId: existing.id } });
      await prisma.localCredential.upsert({
        where: { userId: existing.id },
        update: { passwordHash, failedAttempts: 0, lockedUntil: null },
        create: { userId: existing.id, passwordHash },
      });
    } else {
      const user = await prisma.user.create({
        data: {
          source: 'local',
          username: USER,
          displayName: 'Collapse E2E',
          status: 'active',
          localCredential: { create: { passwordHash } },
        },
      });
      userId = user.id;
    }
    await prisma.userNamespace.upsert({
      where: { userId_service: { userId, service: NAMESPACE } },
      update: { status: 'active' },
      create: { userId, service: NAMESPACE, assignedBy: 'e2e-fixture' },
    });
    await clearGrants();
  }, 90_000);

  afterAll(async () => {
    await prisma.session.deleteMany({ where: { userId } });
    await prisma.grant.deleteMany({ where: { userId } });
    await prisma.userRole.deleteMany({ where: { userId } });
    await prisma.userNamespace.deleteMany({ where: { userId } });
    await prisma.localCredential.deleteMany({ where: { userId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.roleClaim.deleteMany({ where: { role: { name: 'collapse-e2e-role' } } });
    await prisma.role.deleteMany({ where: { name: 'collapse-e2e-role' } });
    await prisma.adGroup.deleteMany({
      where: { groupKey: { in: ['collapse-e2e-group', 'collapse-e2e-group (local)'] } },
    });
    await prisma.claimCatalogEntry.deleteMany({ where: { service: NAMESPACE } });
    await prisma.oidcClient.deleteMany({ where: { id: clientRowId } });
    await app.close();
  });

  it('direct grants: all actions of a controller collapse to the controller claim', async () => {
    await clearGrants();
    await setDirect(DEMO_ALL);
    expect(claimsOf(await login())).toEqual([`${NAMESPACE}.demo`]);
  });

  it('direct grants: all controllers of a service collapse to the service claim', async () => {
    await clearGrants();
    await setDirect([...DEMO_ALL, ...BILLING_ALL]);
    expect(claimsOf(await login())).toEqual([NAMESPACE]);
  });

  it('partial coverage (all but one action) stays individual', async () => {
    await clearGrants();
    await setDirect(DEMO_ALL.slice(0, 3));
    expect(claimsOf(await login())).toEqual(DEMO_ALL.slice(0, 3).sort());
  });

  it('normalizes ancestor redundancy within one source and keeps complete leaf sets', async () => {
    await clearGrants();
    const replaced = await admin('put', `/api/users/${userId}/claims/direct/${NAMESPACE}`, {
      claimKeys: [`${NAMESPACE}.demo`, `${NAMESPACE}.demo.create`],
    }).expect(200);
    expect(replaced.body.claims).toEqual([`${NAMESPACE}.demo`]);
    expect(await prisma.grant.count({ where: { userId, claimKey: `${NAMESPACE}.demo.create` } })).toBe(0);

    await setDirect(DEMO_ALL);
    expect(await prisma.grant.count({ where: { userId } })).toBe(DEMO_ALL.length);
  });

  it('role-sourced full coverage collapses', async () => {
    await clearGrants();
    const role = await admin('post', '/api/roles', {
      name: 'collapse-e2e-role',
      claimKeys: DEMO_ALL,
    });
    expect(role.status).toBe(201);
    await admin('post', `/api/roles/${role.body.id}/assign`, { userIds: [userId] }).expect(200);
    expect(claimsOf(await login())).toEqual([`${NAMESPACE}.demo`]);
  });

  it('cross-source union (direct + role) completing a controller collapses', async () => {
    await clearGrants();
    const role = await admin('post', '/api/roles', {
      name: 'collapse-e2e-role',
      claimKeys: DEMO_ALL.slice(0, 2),
    });
    expect(role.status).toBe(201);
    await admin('post', `/api/roles/${role.body.id}/assign`, { userIds: [userId] }).expect(200);
    await setDirect(DEMO_ALL.slice(2));
    expect(claimsOf(await login())).toEqual([`${NAMESPACE}.demo`]);
  });

  it('local-group rule grants collapse', async () => {
    await clearGrants();
    const created = await admin('post', '/api/ad-groups/local', { groupName: 'collapse-e2e-group' });
    expect(created.status).toBe(201);
    const groupId = created.body.id as string;
    await admin('patch', `/api/ad-groups/${groupId}`, { namespaces: [NAMESPACE] }).expect(200);
    await admin('put', `/api/ad-groups/${groupId}/claims`, { claimKeys: DEMO_ALL }).expect(200);
    await admin('post', `/api/ad-groups/${groupId}/members`, { userId }).expect(201);
    expect(claimsOf(await login())).toEqual([`${NAMESPACE}.demo`]);
    expect(await prisma.grant.count({ where: { userId, grantedBy: 'group-rule' } })).toBe(0);
    const effective = await admin('get', `/api/users/${userId}/claims/effective`).expect(200);
    expect((effective.body.grants as Array<{ sourceType: string }>).some((grant) => grant.sourceType === 'group-claim')).toBe(true);
  });

  it('trusted-client replace-exact write collapses', async () => {
    await clearGrants();
    const res = await request(app.getHttpServer())
      .put(`/api/svc/me/users/${userId}/claims`)
      .set('authorization', `Basic ${BASIC}`)
      .send({ claims: [...DEMO_ALL, ...BILLING_ALL] })
      .expect(200);
    expect((res.body as { added: string[] }).added.length).toBe(6);
    expect(claimsOf(await login())).toEqual([NAMESPACE]);
  });

  it('effective view exposes the user-wide reducedClaims + synthesized wildcards', async () => {
    await clearGrants();
    await setDirect(DEMO_ALL);
    const view = await admin('get', `/api/users/${userId}/claims/effective`).expect(200);
    const body = view.body as {
      reducedClaims: string[];
      synthesizedClaims: string[];
      grants: Array<{ claimKey: string }>;
    };
    // the stored leaves are unchanged (4 rows) …
    expect(body.grants.map((g) => g.claimKey).sort()).toEqual([...DEMO_ALL].sort());
    // … while the reduced union collapses to the controller wildcard
    expect(body.reducedClaims).toEqual([`${NAMESPACE}.demo`]);
    expect(body.synthesizedClaims).toEqual([`${NAMESPACE}.demo`]);
  });

  it('effective view: no synthesized wildcard when only stored roots exist', async () => {
    await clearGrants();
    await setDirect([`${NAMESPACE}.demo`]);
    const view = await admin('get', `/api/users/${userId}/claims/effective`).expect(200);
    const body = view.body as { reducedClaims: string[]; synthesizedClaims: string[] };
    expect(body.reducedClaims).toEqual([`${NAMESPACE}.demo`]);
    expect(body.synthesizedClaims).toEqual([]);
  });

  it('effective view is user-wide, not a next-token preview: disabled membership still appears', async () => {
    // A disabled namespace membership means claimsGetForUser (and the token
    // mint gate) drops this namespace entirely — yet the effective view is a
    // USER-WIDE union of held grants, so the reduced wildcard still shows.
    await clearGrants();
    await setDirect(DEMO_ALL);
    await prisma.userNamespace.update({
      where: { userId_service: { userId, service: NAMESPACE } },
      data: { status: 'disabled' },
    });
    try {
      const view = await admin('get', `/api/users/${userId}/claims/effective`).expect(200);
      const body = view.body as { reducedClaims: string[]; synthesizedClaims: string[] };
      expect(body.reducedClaims).toContain(`${NAMESPACE}.demo`);
      expect(body.synthesizedClaims).toContain(`${NAMESPACE}.demo`);
    } finally {
      await prisma.userNamespace.update({
        where: { userId_service: { userId, service: NAMESPACE } },
        data: { status: 'active' },
      });
    }
  });

  it('after collapse, an action deployed later is covered by the wildcard claim', async () => {
    await clearGrants();
    await setDirect(DEMO_ALL);
    const claims = claimsOf(await login());
    expect(claims).toEqual([`${NAMESPACE}.demo`]);
    expect(hasClaim(claims, `${NAMESPACE}.demo.archive`)).toBe(true);
  });
});
