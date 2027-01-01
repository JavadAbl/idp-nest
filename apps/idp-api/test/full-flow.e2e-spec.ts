/**
 * Full client integration flow (docs/14, idp-client skill "End-to-end flow"):
 * the one suite that walks the SAME client through every leg in order —
 *
 *   1. admin registers a client (clientSecret + brokerKey issued once)
 *      and marks it trusted (the /svc write gate);
 *   2. the trusted client creates a local user in its own namespace
 *      (which also assigns the namespace membership that gates login);
 *   3. before its catalog is published, a grant write for an undeclared
 *      key is refused — the catalog-before-grant ordering constraint;
 *   4. the client publishes its catalog over the broker
 *      (iam.claims.catalog.sync, bare controller/action claims);
 *   5. the trusted client grants a claim directly AND assigns a role;
 *   6. the user logs in through the real OIDC code + PKCE flow and the
 *      access token's claims[] carries exactly the granted keys —
 *      hasClaim() matches what was granted and refuses what was not.
 *
 * Everything runs against its own throwaway client/namespace (`flow-e2e`)
 * so the shared fixture namespaces are untouched. The broker driver is
 * overridden with the in-memory driver so the suite does not depend on a
 * RabbitMQ being up (or BROKER_URL being absent).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { decodeJwt } from 'jose';
import { createIdpTestApp } from './support/idp-test-app.js';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';
import { MemoryBrokerDriver } from '#common/infrastructure/broker/memory-broker.driver.js';
import { BrokerDriverToken } from '#common/infrastructure/broker/broker.driver.js';
import { BrokerEnvelope, signEnvelope } from '#common/infrastructure/broker/broker.contracts.js';
import { hasClaim } from '#common/utils/claims.js';

const IDP = 'http://localhost:3000';
const CLIENT_ID = 'flow-e2e-client';
const NAMESPACE = 'flow-e2e';
const REDIRECT = 'http://localhost:4300/callback';
const RESOURCE = `${IDP}/rs/${NAMESPACE}`;
const USERNAME = 'flow-e2e-user';
const STORED_USERNAME = `${NAMESPACE}_${USERNAME}`;
const PASSWORD = 'flow-e2e-pass-123';
const ROLE_NAME = 'flow-e2e-editor';
const STORED_ROLE_NAME = `${NAMESPACE}_${ROLE_NAME}`;

const ADMIN_USERNAME = process.env.IDP_ADMIN_USERNAME ?? 'admin';
const ADMIN_PASSWORD = process.env.IDP_ADMIN_PASSWORD ?? 'admin';

/** Deterministic PKCE pair so the code exchange actually succeeds. */
function pkcePair(): { verifier: string; challenge: string } {
  const verifier = 'flow-e2e-verifier-0123456789abcdefghijklmnopqrstuvwxyz0123456789';
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

const basic = (id: string, secret: string) =>
  `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`;

describe('Full client flow: register → catalog → grants → OIDC claims (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaProvider;
  let brokerDriver: MemoryBrokerDriver;
  let adminToken: string;
  let client: { id: string; clientId: string; clientSecret: string; brokerKey: string };
  let userId: string;

  const basicAuth = () => basic(client.clientId, client.clientSecret);

  /** Publish a full catalog for this client (bare claims, signed with its brokerKey). */
  async function publishCatalog(claims: Array<{ claim: string; title?: string }>): Promise<void> {
    const envelope: BrokerEnvelope = {
      event: 'iam.claims.catalog.sync',
      client: CLIENT_ID,
      emittedAt: new Date().toISOString(),
      payload: { claims },
    };
    envelope.signature = signEnvelope(envelope, client.brokerKey);
    await brokerDriver.inject(envelope);
  }

  /** Full OIDC login (authorization code + PKCE S256) through the interaction form. */
  async function login(
    username: string,
    password: string,
  ): Promise<{ status: number; accessToken?: string; refreshToken?: string }> {
    const { verifier, challenge } = pkcePair();
    const agent = request.agent(app.getHttpServer());
    const auth = await agent.get(
      `/oidc/auth?client_id=${CLIENT_ID}&response_type=code` +
        `&scope=${encodeURIComponent('openid offline_access')}` +
        `&redirect_uri=${encodeURIComponent(REDIRECT)}&resource=${encodeURIComponent(RESOURCE)}` +
        `&prompt=consent&code_challenge=${challenge}&code_challenge_method=S256` +
        `&state=flow&nonce=flow-nonce`,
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

    const token = await request(app.getHttpServer())
      .post('/oidc/token')
      .set('authorization', basicAuth())
      .type('form')
      .send({
        grant_type: 'authorization_code',
        code,
        redirect_uri: REDIRECT,
        code_verifier: verifier,
        resource: RESOURCE,
      });
    if (token.status !== 200) return { status: token.status };
    const body = token.body as { access_token: string; refresh_token?: string };
    return { status: 200, accessToken: body.access_token, refreshToken: body.refresh_token };
  }

  const claimsOf = (jwt?: string) => (decodeJwt(jwt!) as { claims?: string[] }).claims ?? [];

  /** Remove every row this suite owns (idempotent across runs on the shared DB). */
  async function cleanup(): Promise<void> {
    const user = await prisma.user.findUnique({ where: { username: STORED_USERNAME } });
    if (user) {
      await prisma.grant.deleteMany({ where: { userId: user.id } });
      await prisma.userRole.deleteMany({ where: { userId: user.id } });
      await prisma.session.deleteMany({ where: { userId: user.id } });
      await prisma.localCredential.deleteMany({ where: { userId: user.id } });
      await prisma.userNamespace.deleteMany({ where: { userId: user.id } });
      await prisma.user.delete({ where: { id: user.id } });
    }
    const role = await prisma.role.findUnique({ where: { name: STORED_ROLE_NAME } });
    if (role) {
      await prisma.roleClaim.deleteMany({ where: { roleId: role.id } });
      await prisma.userRole.deleteMany({ where: { roleId: role.id } });
      await prisma.role.delete({ where: { id: role.id } });
    }
    await prisma.claimCatalogEntry.deleteMany({ where: { service: NAMESPACE } });
    await prisma.brokerEvent.deleteMany({ where: { service: CLIENT_ID } });
    await prisma.oidcClient.deleteMany({ where: { clientId: CLIENT_ID } });
  }

  beforeAll(async () => {
    brokerDriver = new MemoryBrokerDriver();
    app = await createIdpTestApp((builder) =>
      builder.overrideProvider(BrokerDriverToken).useValue(brokerDriver),
    );
    await app.init();
    prisma = app.get(PrismaProvider);

    await cleanup();

    const res = await request(app.getHttpServer())
      .post('/api/auth/admin-token')
      .send({ username: ADMIN_USERNAME, password: ADMIN_PASSWORD });
    adminToken = res.body.token as string;
    expect(adminToken).toBeTruthy();
  }, 90_000);

  afterAll(async () => {
    await cleanup();
    await app?.close();
  });

  it('1) admin registers the client; the secret and brokerKey are issued once', async () => {
    const created = await request(app.getHttpServer())
      .post('/api/Clients')
      .set('authorization', `Bearer ${adminToken}`)
      .send({
        clientId: CLIENT_ID,
        clientName: 'Flow E2E Client',
        serviceNamespace: NAMESPACE,
        redirectUris: [REDIRECT],
      })
      .expect(201);
    client = created.body as typeof client;
    expect(client.clientId).toBe(CLIENT_ID);
    expect(client.clientSecret).toBeTruthy();
    expect(client.brokerKey).toBeTruthy();
  });

  it('2) trusted client creates a local user bound to its namespace (membership gates login)', async () => {
    // Untrusted first: the write gate is real before the admin flips trust.
    await request(app.getHttpServer())
      .post('/api/svc/me/users')
      .set('authorization', basicAuth())
      .send({ username: USERNAME, password: PASSWORD })
      .expect(403);

    // Admin marks the client trusted (console-only decision).
    await request(app.getHttpServer())
      .patch(`/api/Clients/${client.id}`)
      .set('authorization', `Bearer ${adminToken}`)
      .send({ trusted: true })
      .expect(200);

    const user = await request(app.getHttpServer())
      .post('/api/svc/me/users')
      .set('authorization', basicAuth())
      .send({ username: USERNAME, password: PASSWORD, displayName: 'Flow E2E User' })
      .expect(201);
    userId = (user.body as { id: string }).id;
    expect(user.body.username).toBe(STORED_USERNAME);
    expect(user.body.namespaces).toEqual([NAMESPACE]);

    // The login gate prerequisite: the user now holds the namespace.
    const membership = await prisma.userNamespace.findUnique({
      where: { userId_service: { userId, service: NAMESPACE } },
    });
    expect(membership).not.toBeNull();
  });

  it('3) before the catalog is published, a grant write for an undeclared key is rejected', async () => {
    const catalog = await request(app.getHttpServer())
      .get('/api/svc/me/catalog')
      .set('authorization', basicAuth())
      .expect(200);
    expect(catalog.body.totalCount).toBe(0);

    const early = await request(app.getHttpServer())
      .put(`/api/svc/me/users/${userId}/claims`)
      .set('authorization', basicAuth())
      .send({ claims: [`${NAMESPACE}.orders.list`] })
      .expect(400);
    expect(String(early.body.message)).toContain('not in the approved catalog');
  });

  it('4) the client publishes its catalog over the broker — keys are qualified by the IdP', async () => {
    await publishCatalog([
      { claim: 'orders/list', title: 'List orders' },
      { claim: 'orders/cancel', title: 'Cancel an order' },
      { claim: 'orders/audit', title: 'Audit orders' },
    ]);

    const catalog = await request(app.getHttpServer())
      .get('/api/svc/me/catalog')
      .set('authorization', basicAuth())
      .expect(200);
    const keys = (catalog.body.items as Array<{ key: string }>).map((e) => e.key).sort();
    expect(keys).toEqual([
      `${NAMESPACE}.orders.audit`,
      `${NAMESPACE}.orders.cancel`,
      `${NAMESPACE}.orders.list`,
    ]);

    // Publishing declared the claims; it granted nobody anything yet.
    const check = await request(app.getHttpServer())
      .get(`/api/svc/me/users/${userId}/claims`)
      .set('authorization', basicAuth())
      .expect(200);
    expect(check.body.claims).toEqual([]);
  });

  it('5) trusted client grants one claim directly and one via a role', async () => {
    const direct = await request(app.getHttpServer())
      .put(`/api/svc/me/users/${userId}/claims`)
      .set('authorization', basicAuth())
      .send({ claims: [`${NAMESPACE}.orders.list`] })
      .expect(200);
    expect(direct.body.added).toEqual([`${NAMESPACE}.orders.list`]);

    const role = await request(app.getHttpServer())
      .post('/api/svc/me/roles')
      .set('authorization', basicAuth())
      .send({ name: ROLE_NAME, claimKeys: [`${NAMESPACE}.orders.cancel`] })
      .expect(201);
    expect(role.body.name).toBe(STORED_ROLE_NAME);
    expect(role.body.namespace).toBe(NAMESPACE);

    const assigned = await request(app.getHttpServer())
      .post(`/api/svc/me/roles/${role.body.id}/assign`)
      .set('authorization', basicAuth())
      .send({ userIds: [userId] })
      .expect(200);
    expect(assigned.body.assigned).toBe(1);

    // The svc view reports both provenances (direct write vs role).
    const view = await request(app.getHttpServer())
      .get(`/api/svc/me/users/${userId}/claims`)
      .set('authorization', basicAuth())
      .expect(200);
    const byKey = new Map(
      (view.body.claims as Array<{ claimKey: string; sourceType: string; sourceName: string; grantedBy: string }>).map((c) => [c.claimKey, c]),
    );
    expect(byKey.get(`${NAMESPACE}.orders.list`)?.sourceType).toBe('direct');
    expect(byKey.get(`${NAMESPACE}.orders.list`)?.grantedBy).toBe(`svc:${CLIENT_ID}`);
    expect(byKey.get(`${NAMESPACE}.orders.cancel`)?.sourceType).toBe('role');
    expect(byKey.get(`${NAMESPACE}.orders.cancel`)?.sourceName).toBe(STORED_ROLE_NAME);
  });

  it('6) the user logs in via OIDC and the access token carries exactly the granted claims', async () => {
    const res = await login(STORED_USERNAME, PASSWORD);
    expect(res.status).toBe(200);
    expect(res.accessToken).toBeTruthy();

    const payload = decodeJwt(res.accessToken!) as { aud: string; claims?: string[] };
    expect(payload.aud).toBe(RESOURCE);
    const claims = claimsOf(res.accessToken);

    // Direct grant + role key travel; the undeclared-nobody-granted key does not.
    expect(claims).toEqual(expect.arrayContaining([`${NAMESPACE}.orders.list`, `${NAMESPACE}.orders.cancel`]));
    expect(claims).not.toContain(`${NAMESPACE}.orders.audit`);
    expect(claims).not.toContain(NAMESPACE); // no namespace-root grant

    // The normative matcher agrees with the token.
    expect(hasClaim(claims, `${NAMESPACE}.orders.list`)).toBe(true);
    expect(hasClaim(claims, `${NAMESPACE}.orders.cancel`)).toBe(true);
    expect(hasClaim(claims, `${NAMESPACE}.orders.audit`)).toBe(false);
    expect(hasClaim(claims, 'other.orders.list')).toBe(false);

    // Refresh keeps the claims (and the audience) — the chain survives rotation.
    expect(res.refreshToken).toBeTruthy();
    const refreshed = await request(app.getHttpServer())
      .post('/oidc/token')
      .set('authorization', basicAuth())
      .type('form')
      .send({ grant_type: 'refresh_token', refresh_token: res.refreshToken!, resource: RESOURCE })
      .expect(200);
    const refreshedClaims = claimsOf((refreshed.body as { access_token: string }).access_token);
    expect(refreshedClaims).toEqual(expect.arrayContaining([`${NAMESPACE}.orders.list`, `${NAMESPACE}.orders.cancel`]));
    expect(refreshedClaims).not.toContain(`${NAMESPACE}.orders.audit`);
  });
});
