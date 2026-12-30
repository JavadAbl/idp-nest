import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { createIdpTestApp } from './support/idp-test-app.js';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';
import { ensureFixtureNamespaces } from './support/fixture-namespaces.js';
import { ensureFixtureClients, HR_CLIENT, SALES_CLIENT } from './support/fixture-clients.js';
import { hashPassword } from '#common/utils/password.js';

const IDP = 'http://localhost:3000';
const REDIRECT = SALES_CLIENT.redirect;
const RESOURCE = SALES_CLIENT.resource;

function pkcePair(): { verifier: string; challenge: string } {
  const verifier = 'svc-users-e2e-verifier-0123456789abcdefghijklmnopqrstuvwxyz012345';
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

/**
 * Trusted-client user management + admin user editing (docs/03, docs/14 §3).
 *
 * - Trusted clients create LOCAL users bound to exactly their own namespace.
 * - Trusted clients change passwords of local users holding their namespace
 *   (admin-created or created by a sibling client sharing the namespace).
 * - Only the admin edits profiles; AD accounts are read-only for profile and
 *   password; status works for both sources and is ANDed with adEnabled.
 */
describe('Trusted clients: user creation + password change (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaProvider;
  let adminToken: string;

  const basic = (id: string, secret: string) =>
    `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`;

  const sales = () => basic(SALES_CLIENT.clientId, SALES_CLIENT.clientSecret);
  const hr = () => basic(HR_CLIENT.clientId, HR_CLIENT.clientSecret);

  /** Full OIDC login through the interaction form for the sales fixture client. */
  async function interactionLogin(
    username: string,
    password: string,
  ): Promise<{ status: number; tokens?: { access_token: string } }> {
    const { verifier, challenge } = pkcePair();
    const agent = request.agent(app.getHttpServer());
    const auth = await agent.get(
      `/oidc/auth?client_id=${SALES_CLIENT.clientId}&response_type=code&scope=${encodeURIComponent('openid')}` +
        `&redirect_uri=${encodeURIComponent(REDIRECT)}&resource=${encodeURIComponent(RESOURCE)}` +
        `&code_challenge=${challenge}&code_challenge_method=S256&state=su&nonce=su-nonce`,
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
      .set('authorization', sales())
      .type('form')
      .send({
        grant_type: 'authorization_code',
        code,
        redirect_uri: REDIRECT,
        code_verifier: verifier,
        resource: RESOURCE,
      });
    return token.status === 200
      ? { status: 200, tokens: token.body as { access_token: string } }
      : { status: token.status };
  }

  const TEST_USERNAMES = [
    'sales_svc-created-sales',
    'sales_svc-created-sales-dup',
    'sales_svc-dup-probe',
    'sales_svc-created-prefixed',
    'svc-shared-user',
    'svc-hr-only-user',
    'svc-ad-user',
    'admin-edit-local',
    'sales_svc-created-ns-probe',
    'svc-ns-status-user',
    'admin-ns-status-user',
    'global-wins-status-user',
  ];

  const cleanupUsers = async () => {
    const users = await prisma.user.findMany({
      where: { username: { in: TEST_USERNAMES } },
      select: { id: true },
    });
    const ids = users.map((u) => u.id);
    if (ids.length === 0) return;
    await prisma.localCredential.deleteMany({ where: { userId: { in: ids } } });
    await prisma.userNamespace.deleteMany({ where: { userId: { in: ids } } });
    await prisma.grant.deleteMany({ where: { userId: { in: ids } } });
    await prisma.userRole.deleteMany({ where: { userId: { in: ids } } });
    await prisma.session.deleteMany({ where: { userId: { in: ids } } });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
  };

  beforeAll(async () => {
    app = await createIdpTestApp();
    await app.init();
    prisma = app.get(PrismaProvider);

    const res = await request(app.getHttpServer())
      .post('/api/auth/admin-token')
      .send({
        username: process.env.IDP_ADMIN_USERNAME ?? 'admin',
        password: process.env.IDP_ADMIN_PASSWORD ?? 'admin-password-123',
      });
    adminToken = res.body.token as string;

    await ensureFixtureClients(prisma);
    await prisma.oidcClient.update({ where: { clientId: SALES_CLIENT.clientId }, data: { trusted: true } });
    await prisma.oidcClient.update({ where: { clientId: HR_CLIENT.clientId }, data: { trusted: false } });

    // Cleanup any rows from a previous run so usernames are free.
    await cleanupUsers();
  }, 90_000);

  afterAll(async () => {
    await cleanupUsers();
    await app?.close();
  });

  it('untrusted client: user creation and password change are 403', async () => {
    const create = await request(app.getHttpServer())
      .post('/api/svc/me/users')
      .set('authorization', hr())
      .send({ username: 'svc-hr-only-user', password: 'password-12345' })
      .expect(403);
    expect(String(create.body.message)).toContain('not trusted');

    const pwd = await request(app.getHttpServer())
      .patch('/api/svc/me/users/00000000-0000-4000-8000-000000000000/password')
      .set('authorization', hr())
      .send({ password: 'password-12345' })
      .expect(403);
    expect(String(pwd.body.message)).toContain('not trusted');
  });

  it('trusted client creates a local user bound to exactly its own namespace (name is namespaced)', async () => {
    const created = await request(app.getHttpServer())
      .post('/api/svc/me/users')
      .set('authorization', sales())
      .send({
        username: 'svc-created-sales',
        password: 'password-12345',
        email: 'svc-created-sales@corp.local',
        displayName: 'Svc Created Sales',
      })
      .expect(201);

    expect(created.body.username).toBe(`${SALES_CLIENT.namespace}_svc-created-sales`);
    expect(created.body.source).toBe('local');
    expect(created.body.status).toBe('active');
    expect(created.body.namespaces).toEqual(['sales']);

    const row = await prisma.user.findUniqueOrThrow({
      where: { username: 'sales_svc-created-sales' },
      include: { namespaces: true, localCredential: true },
    });
    expect(row.createdBy).toBe(`svc:${SALES_CLIENT.clientId}`);
    expect(row.namespaces.map((n) => n.service)).toEqual([SALES_CLIENT.namespace]);
    expect(row.namespaces[0].assignedBy).toBe(`svc:${SALES_CLIENT.clientId}`);
    expect(row.localCredential).not.toBeNull();
  });

  it('client-supplied username that already carries the namespace prefix is not doubled', async () => {
    const created = await request(app.getHttpServer())
      .post('/api/svc/me/users')
      .set('authorization', sales())
      .send({ username: 'sales_svc-created-prefixed', password: 'password-12345' })
      .expect(201);
    expect(created.body.username).toBe('sales_svc-created-prefixed');
    expect(await prisma.user.count({ where: { username: 'sales_svc-created-prefixed' } })).toBe(1);
    expect(await prisma.user.count({ where: { username: 'sales_sales_svc-created-prefixed' } })).toBe(0);
  });

  it('trusted client cannot widen namespaces via the body — namespace comes from the client row only', async () => {
    const created = await request(app.getHttpServer())
      .post('/api/svc/me/users')
      .set('authorization', sales())
      .send({
        username: 'svc-created-ns-probe',
        password: 'password-12345',
        namespaces: ['sales', 'hr'],
      })
      .expect(201);
    expect(created.body.namespaces).toEqual(['sales']);
    const row = await prisma.user.findUniqueOrThrow({
      where: { username: 'sales_svc-created-ns-probe' },
      include: { namespaces: true },
    });
    expect(row.namespaces.map((n) => n.service)).toEqual(['sales']);
  });

  it('duplicate username returns 409', async () => {
    await request(app.getHttpServer())
      .post('/api/svc/me/users')
      .set('authorization', sales())
      .send({ username: 'svc-created-sales', password: 'password-12345' })
      .expect(409);
  });

  it('trusted client changes password for a local user holding its namespace', async () => {
    // A user who belongs to BOTH namespaces: every namespace's trusted client
    // may change the password (created by the admin console, not by sales).
    await prisma.user.create({
      data: {
        source: 'local',
        username: 'svc-shared-user',
        status: 'active',
        localCredential: { create: { passwordHash: await hashPassword('old-password-123') } },
      },
    });
    await ensureFixtureNamespaces(prisma, 'svc-shared-user', [SALES_CLIENT.namespace, HR_CLIENT.namespace]);
    const shared = await prisma.user.findUniqueOrThrow({ where: { username: 'svc-shared-user' } });

    await request(app.getHttpServer())
      .patch(`/api/svc/me/users/${shared.id}/password`)
      .set('authorization', sales())
      .send({ password: 'new-password-123' })
      .expect(200);

    // the HR fixture client is untrusted in this fixture: trust gate comes first (403).
    await request(app.getHttpServer())
      .patch(`/api/svc/me/users/${shared.id}/password`)
      .set('authorization', hr())
      .send({ password: 'nope-password-123' })
      .expect(403);

    // Once trusted, the HR client may change it too — the user belongs to hr.
    await prisma.oidcClient.update({ where: { clientId: HR_CLIENT.clientId }, data: { trusted: true } });
    await request(app.getHttpServer())
      .patch(`/api/svc/me/users/${shared.id}/password`)
      .set('authorization', hr())
      .send({ password: 'newer-password-123' })
      .expect(200);

    // A trusted HR client cannot touch a sales-only user (404, same as unknown).
    const salesOnly = await prisma.user.findUniqueOrThrow({ where: { username: 'sales_svc-created-sales' } });
    const cross = await request(app.getHttpServer())
      .patch(`/api/svc/me/users/${salesOnly.id}/password`)
      .set('authorization', hr())
      .send({ password: 'cross-password-123' });
    expect(cross.status).toBe(404);

    const unknown = await request(app.getHttpServer())
      .patch('/api/svc/me/users/00000000-0000-4000-8000-000000000000/password')
      .set('authorization', sales())
      .send({ password: 'password-12345' });
    expect(unknown.status).toBe(404);
    expect(cross.body.message).toBe(unknown.body.message);

    await prisma.oidcClient.update({ where: { clientId: HR_CLIENT.clientId }, data: { trusted: false } });
  });

  it('trusted client cannot change an AD user password (409)', async () => {
    const ad = await prisma.user.upsert({
      where: { username: 'svc-ad-user' },
      update: { status: 'active' },
      create: {
        source: 'ad',
        externalId: 'S-1-5-21-0000000000-0000000000-0000000000-9999',
        username: 'svc-ad-user',
        status: 'active',
      },
    });
    await ensureFixtureNamespaces(prisma, 'svc-ad-user', [SALES_CLIENT.namespace]);
    await request(app.getHttpServer())
      .patch(`/api/svc/me/users/${ad.id}/password`)
      .set('authorization', sales())
      .send({ password: 'password-12345' })
      .expect(409);
  });

  it('admin edits a local user: username, email, displayName, status, password', async () => {
    const created = await request(app.getHttpServer())
      .post('/api/Users')
      .set('authorization', `Bearer ${adminToken}`)
      .send({ username: 'admin-edit-local', password: 'initial-password-1' })
      .expect(201);
    const id = created.body.id as string;

    const updated = await request(app.getHttpServer())
      .patch(`/api/Users/${id}`)
      .set('authorization', `Bearer ${adminToken}`)
      .send({
        username: 'admin-edit-local',
        email: 'edited@corp.local',
        displayName: 'Edited Local',
        status: 'disabled',
        password: 'changed-password-1',
      })
      .expect(200);
    expect(updated.body.email).toBe('edited@corp.local');
    expect(updated.body.displayName).toBe('Edited Local');
    expect(updated.body.status).toBe('disabled');

    const row = await prisma.user.findUniqueOrThrow({
      where: { id },
      include: { localCredential: true },
    });
    expect(row.localCredential).not.toBeNull();
  });

  it('admin status toggle works for AD users, but AD profile/password edits are rejected (409)', async () => {
    const ad = await prisma.user.upsert({
      where: { username: 'svc-ad-user' },
      update: { status: 'active' },
      create: {
        source: 'ad',
        externalId: 'S-1-5-21-0000000000-0000000000-0000000000-9999',
        username: 'svc-ad-user',
        status: 'active',
      },
    });

    await request(app.getHttpServer())
      .patch(`/api/Users/${ad.id}`)
      .set('authorization', `Bearer ${adminToken}`)
      .send({ status: 'disabled' })
      .expect(200);

    await request(app.getHttpServer())
      .patch(`/api/Users/${ad.id}`)
      .set('authorization', `Bearer ${adminToken}`)
      .send({ displayName: 'Nope' })
      .expect(409);

    await request(app.getHttpServer())
      .patch(`/api/Users/${ad.id}`)
      .set('authorization', `Bearer ${adminToken}`)
      .send({ password: 'password-12345' })
      .expect(409);
  });

  it('a client-created local user logs in directly (no password-change step)', async () => {
    const login = await interactionLogin('sales_svc-created-sales', 'password-12345');
    expect(login.status).toBe(200);
    expect(login.tokens?.access_token).toBeTruthy();
  });

  it('AD login is refused when the admin status is disabled (even with AD active)', async () => {
    // jdoe is the dev-mode AD fixture user; make sure it holds the sales
    // namespace (the login gate) and is active in both dimensions to start.
    await ensureFixtureNamespaces(prisma, 'jdoe', [SALES_CLIENT.namespace]);
    await prisma.user.updateMany({
      where: { username: 'jdoe' },
      data: { status: 'active', adEnabled: true },
    });

    // Baseline: AD login works.
    expect((await interactionLogin('jdoe', 'domain-password-123')).tokens).toBeTruthy();

    // Admin disabled, AD still enabled → login refused.
    await prisma.user.updateMany({ where: { username: 'jdoe' }, data: { status: 'disabled', adEnabled: true } });
    expect((await interactionLogin('jdoe', 'domain-password-123')).tokens).toBeUndefined();

    // Restore.
    await prisma.user.updateMany({ where: { username: 'jdoe' }, data: { status: 'active', adEnabled: true } });
    expect((await interactionLogin('jdoe', 'domain-password-123')).tokens).toBeTruthy();
  });

  it('an admin-disabled local user cannot log in', async () => {
    const user = await prisma.user.findUniqueOrThrow({ where: { username: 'sales_svc-created-sales' } });
    await request(app.getHttpServer())
      .patch(`/api/Users/${user.id}`)
      .set('authorization', `Bearer ${adminToken}`)
      .send({ status: 'disabled' })
      .expect(200);
    expect((await interactionLogin('sales_svc-created-sales', 'password-12345')).tokens).toBeUndefined();
    await request(app.getHttpServer())
      .patch(`/api/Users/${user.id}`)
      .set('authorization', `Bearer ${adminToken}`)
      .send({ status: 'active' })
      .expect(200);
  });

  it('trusted client disables a user only inside its own namespace; another namespace is unaffected', async () => {
    // A local user holding BOTH namespaces, created by the admin so neither
    // client owns the account itself.
    await prisma.user.create({
      data: {
        source: 'local',
        username: 'svc-ns-status-user',
        status: 'active',
        localCredential: { create: { passwordHash: await hashPassword('password-12345') } },
      },
    });
    await ensureFixtureNamespaces(prisma, 'svc-ns-status-user', [SALES_CLIENT.namespace, HR_CLIENT.namespace]);
    const user = await prisma.user.findUniqueOrThrow({ where: { username: 'svc-ns-status-user' } });
    TEST_USERNAMES.push('svc-ns-status-user');

    // Baseline: sales client can log the user in.
    expect((await interactionLogin('svc-ns-status-user', 'password-12345')).tokens).toBeTruthy();

    // Sales disables the user in its own namespace only.
    const disabled = await request(app.getHttpServer())
      .patch(`/api/svc/me/users/${user.id}/status`)
      .set('authorization', sales())
      .send({ status: 'disabled' })
      .expect(200);
    expect(disabled.body).toMatchObject({ userId: user.id, namespace: 'sales', status: 'disabled' });

    // Membership row carries the disabled state; User.status is untouched.
    const rows = await prisma.userNamespace.findMany({ where: { userId: user.id }, orderBy: { service: 'asc' } });
    expect(rows.find((r) => r.service === 'sales')?.status).toBe('disabled');
    expect(rows.find((r) => r.service === 'hr')?.status).toBe('active');
    const global = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(global.status).toBe('active');

    // Sales login is now refused.
    expect((await interactionLogin('svc-ns-status-user', 'password-12345')).tokens).toBeUndefined();

    // The svc read surface distinguishes namespace status from global status.
    const list = await request(app.getHttpServer())
      .get('/api/svc/me/users?pageSize=100')
      .set('authorization', sales())
      .expect(200);
    const item = (list.body.items as Array<{ id: string; namespaceStatus: string; status: string }>).find(
      (u) => u.id === user.id,
    );
    expect(item?.namespaceStatus).toBe('disabled');
    expect(item?.status).toBe('active');

    // Re-enabling restores sales login.
    await request(app.getHttpServer())
      .patch(`/api/svc/me/users/${user.id}/status`)
      .set('authorization', sales())
      .send({ status: 'active' })
      .expect(200);
    expect((await interactionLogin('svc-ns-status-user', 'password-12345')).tokens).toBeTruthy();
  });

  it('svc status endpoint enforces trust, validation, and no-oracle 404s', async () => {
    const salesOnly = await prisma.user.findUniqueOrThrow({ where: { username: 'sales_svc-created-sales' } });

    // Untrusted client: 403 before anything else.
    const untrusted = await request(app.getHttpServer())
      .patch(`/api/svc/me/users/${salesOnly.id}/status`)
      .set('authorization', hr())
      .send({ status: 'disabled' })
      .expect(403);
    expect(String(untrusted.body.message)).toContain('not trusted');

    // Invalid status body: 400.
    await request(app.getHttpServer())
      .patch(`/api/svc/me/users/${salesOnly.id}/status`)
      .set('authorization', sales())
      .send({ status: 'paused' })
      .expect(400);

    // HR is trusted here, but the user is outside its namespace: same 404 as unknown.
    await prisma.oidcClient.update({ where: { clientId: HR_CLIENT.clientId }, data: { trusted: true } });
    const cross = await request(app.getHttpServer())
      .patch(`/api/svc/me/users/${salesOnly.id}/status`)
      .set('authorization', hr())
      .send({ status: 'disabled' });
    const unknown = await request(app.getHttpServer())
      .patch('/api/svc/me/users/00000000-0000-4000-8000-000000000000/status')
      .set('authorization', sales())
      .send({ status: 'disabled' });
    expect(cross.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(cross.body.message).toBe(unknown.body.message);
    await prisma.oidcClient.update({ where: { clientId: HR_CLIENT.clientId }, data: { trusted: false } });
  });

  it('admin can set per-namespace status and bulk status across all memberships', async () => {
    await prisma.user.create({
      data: {
        source: 'local',
        username: 'admin-ns-status-user',
        status: 'active',
        localCredential: { create: { passwordHash: await hashPassword('password-12345') } },
      },
    });
    await ensureFixtureNamespaces(prisma, 'admin-ns-status-user', [SALES_CLIENT.namespace, HR_CLIENT.namespace]);
    const user = await prisma.user.findUniqueOrThrow({ where: { username: 'admin-ns-status-user' } });
    TEST_USERNAMES.push('admin-ns-status-user');

    // Per-namespace endpoint.
    const one = await request(app.getHttpServer())
      .patch(`/api/Users/${user.id}/namespaces/sales/status`)
      .set('authorization', `Bearer ${adminToken}`)
      .send({ status: 'disabled' })
      .expect(200);
    expect(one.body).toEqual({ userId: user.id, service: 'sales', status: 'disabled' });

    // GET exposes status per row and namespaceStatuses on the user.
    const memberships = await request(app.getHttpServer())
      .get(`/api/Users/${user.id}/namespaces`)
      .set('authorization', `Bearer ${adminToken}`)
      .expect(200);
    const salesRow = (memberships.body.rows as Array<{ service: string; status: string }>).find(
      (r) => r.service === 'sales',
    );
    expect(salesRow?.status).toBe('disabled');

    const userView = await request(app.getHttpServer())
      .get(`/api/Users/${user.id}`)
      .set('authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(userView.body.namespaceStatuses).toMatchObject({ sales: 'disabled', hr: 'active' });

    // Bulk all-namespace disable via the replace endpoint.
    await request(app.getHttpServer())
      .patch(`/api/Users/${user.id}/namespaces`)
      .set('authorization', `Bearer ${adminToken}`)
      .send({
        namespaces: ['sales', 'hr'],
        statuses: { sales: 'disabled', hr: 'disabled' },
      })
      .expect(200);

    // Both memberships disabled.
    const rows = await prisma.userNamespace.findMany({ where: { userId: user.id } });
    expect(rows.every((r) => r.status === 'disabled')).toBe(true);

    // Existing membership edit preserves status for kept rows.
    await request(app.getHttpServer())
      .patch(`/api/Users/${user.id}/namespaces`)
      .set('authorization', `Bearer ${adminToken}`)
      .send({ namespaces: ['sales'] })
      .expect(200);
    const kept = await prisma.userNamespace.findUniqueOrThrow({
      where: { userId_service: { userId: user.id, service: 'sales' } },
    });
    expect(kept.status).toBe('disabled');
  });

  it('global disable still wins over namespace activation', async () => {
    await prisma.user.create({
      data: {
        source: 'local',
        username: 'global-wins-status-user',
        status: 'active',
        localCredential: { create: { passwordHash: await hashPassword('password-12345') } },
      },
    });
    await ensureFixtureNamespaces(prisma, 'global-wins-status-user', [SALES_CLIENT.namespace]);
    const user = await prisma.user.findUniqueOrThrow({ where: { username: 'global-wins-status-user' } });
    TEST_USERNAMES.push('global-wins-status-user');

    // Trusted client disables then re-enables its namespace membership.
    await request(app.getHttpServer())
      .patch(`/api/svc/me/users/${user.id}/status`)
      .set('authorization', sales())
      .send({ status: 'disabled' })
      .expect(200);
    await request(app.getHttpServer())
      .patch(`/api/svc/me/users/${user.id}/status`)
      .set('authorization', sales())
      .send({ status: 'active' })
      .expect(200);

    // Global disable still blocks login even though the membership is active.
    await prisma.user.update({ where: { id: user.id }, data: { status: 'disabled' } });
    expect((await interactionLogin('global-wins-status-user', 'password-12345')).tokens).toBeUndefined();
  });
});
