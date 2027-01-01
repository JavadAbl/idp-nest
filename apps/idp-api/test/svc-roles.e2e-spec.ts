import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { createIdpTestApp } from './support/idp-test-app.js';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';
import { ensureFixtureNamespaces } from './support/fixture-namespaces.js';
import { ensureFixtureCatalog } from './support/fixture-catalog.js';
import { ensureFixtureClients, HR_CLIENT, SALES_CLIENT } from './support/fixture-clients.js';

/**
 * Trusted-client role management through the /svc API.
 *
 * A trusted client manages roles ONLY inside its own service namespace:
 * - reads (/svc/me/roles, /svc/me/users/:id/roles) are open to every
 *   registered client and scoped to the client's namespace;
 * - writes (create / edit / delete / assign / unassign) are 403 for an
 *   untrusted client;
 * - every role operation is bounded by the namespace derived from the
 *   authenticated OidcClient row — foreign role ids are 404 (no existence
 *   oracle) and foreign claim keys are 400.
 */
describe('Trusted clients + svc role API (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaProvider;
  let salesUserId: string;
  let hrOnlyUserId: string;

  const basic = (id: string, secret: string) =>
    `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`;

  const sales = () => basic(SALES_CLIENT.clientId, SALES_CLIENT.clientSecret);
  const hr = () => basic(HR_CLIENT.clientId, HR_CLIENT.clientSecret);

  const cleanupRoles = async (names: string[]) => {
    await prisma.roleClaim.deleteMany({ where: { role: { name: { in: names } } } });
    await prisma.role.deleteMany({ where: { name: { in: names } } });
  };

  beforeAll(async () => {
    app = await createIdpTestApp();
    await app.init();
    prisma = app.get(PrismaProvider);
    await ensureFixtureCatalog(prisma);
    await ensureFixtureClients(prisma);

    await prisma.oidcClient.update({ where: { clientId: SALES_CLIENT.clientId }, data: { trusted: true } });
    await prisma.oidcClient.update({ where: { clientId: HR_CLIENT.clientId }, data: { trusted: false } });

    for (const [username, services] of [
      ['svc-role-sales-user', ['sales']],
      ['svc-role-hr-user', ['hr']],
    ] as const) {
      await prisma.user.upsert({
        where: { username },
        update: { status: 'active' },
        create: { source: 'local', username, displayName: username, status: 'active' },
      });
      await ensureFixtureNamespaces(prisma, username, [...services]);
    }
    salesUserId = (await prisma.user.findUniqueOrThrow({ where: { username: 'svc-role-sales-user' } })).id;
    hrOnlyUserId = (await prisma.user.findUniqueOrThrow({ where: { username: 'svc-role-hr-user' } })).id;

    await cleanupRoles(['sales_e2e-svc-sales-editor', 'sales_e2e-svc-sales-editor-v2', 'sales_e2e-svc-sales-prefixed', 'e2e-svc-hr-admin']);
  });

  afterAll(async () => {
    await cleanupRoles(['sales_e2e-svc-sales-editor', 'sales_e2e-svc-sales-editor-v2', 'sales_e2e-svc-sales-prefixed', 'e2e-svc-hr-admin']);
    await app?.close();
  });

  it('untrusted client: role writes are 403', async () => {
    const create = await request(app.getHttpServer())
      .post('/api/svc/me/roles')
      .set('authorization', hr())
      .send({ name: 'e2e-svc-hr-blocked', claimKeys: ['hr.employees.list'] })
      .expect(403);
    expect(String(create.body.message)).toContain('not trusted');

    const assign = await request(app.getHttpServer())
      .post('/api/svc/me/roles/00000000-0000-4000-8000-000000000000/assign')
      .set('authorization', hr())
      .send({ userIds: [hrOnlyUserId] })
      .expect(403);
    expect(String(assign.body.message)).toContain('not trusted');
  });

  it('reads are open to untrusted clients, scoped to their own namespace', async () => {
    // An hr role visible to the admin side, but never to the sales client.
    await prisma.role.create({
      data: {
        name: 'e2e-svc-hr-admin',
        namespace: 'hr',
        claims: { create: { claimKey: 'hr.employees.list', addedBy: 'e2e' } },
      },
    });

    const res = await request(app.getHttpServer())
      .get('/api/svc/me/roles?pageSize=100')
      .set('authorization', sales())
      .expect(200);
    const names = (res.body.items as Array<{ name: string; namespace: string }>).map((r) => r.name);
    expect(names).not.toContain('e2e-svc-hr-admin');
    expect((res.body.items as Array<{ namespace: string }>).every((r) => r.namespace === 'sales')).toBe(true);
  });

  it('trusted client: create role in own namespace; stored name is namespace-prefixed; foreign keys and unknown catalog keys are 400', async () => {
    const created = await request(app.getHttpServer())
      .post('/api/svc/me/roles')
      .set('authorization', sales())
      .send({
        name: 'e2e-svc-sales-editor',
        description: 'Sales editor from svc',
        claimKeys: ['sales.deals.list', 'sales.deals.update'],
      })
      .expect(201);
    expect(created.body.name).toBe('sales_e2e-svc-sales-editor');
    expect(created.body.namespace).toBe('sales');
    expect(created.body.claims).toEqual(['sales.deals.list', 'sales.deals.update']);

    // An already-prefixed name is not doubled, and two namespaces cannot collide.
    const prefixed = await request(app.getHttpServer())
      .post('/api/svc/me/roles')
      .set('authorization', sales())
      .send({
        name: 'sales_e2e-svc-sales-prefixed',
        claimKeys: ['sales.deals.list'],
      })
      .expect(201);
    expect(prefixed.body.name).toBe('sales_e2e-svc-sales-prefixed');
    expect(await prisma.role.count({ where: { name: 'sales_sales_e2e-svc-sales-prefixed' } })).toBe(0);

    const foreign = await request(app.getHttpServer())
      .post('/api/svc/me/roles')
      .set('authorization', sales())
      .send({ name: 'e2e-svc-sales-bad', claimKeys: ['sales.deals.list', 'hr.employees.list'] })
      .expect(400);
    expect(String(foreign.body.message)).toContain("outside the 'sales' namespace");

    const unknown = await request(app.getHttpServer())
      .post('/api/svc/me/roles')
      .set('authorization', sales())
      .send({ name: 'e2e-svc-sales-bad', claimKeys: ['sales.deals.teleport'] })
      .expect(400);
    expect(String(unknown.body.message)).toContain('not in the catalog');
  });

  it('trusted client: edit and delete are bounded to its own namespace', async () => {
    const list = await request(app.getHttpServer())
      .get('/api/svc/me/roles?pageSize=100')
      .set('authorization', sales())
      .expect(200);
    const role = (list.body.items as Array<{ id: string; name: string }>).find((r) => r.name === 'sales_e2e-svc-sales-editor')!;
    const hrRole = await prisma.role.findUniqueOrThrow({ where: { name: 'e2e-svc-hr-admin' } });

    // foreign role id → 404 (no existence oracle)
    await request(app.getHttpServer())
      .patch(`/api/svc/me/roles/${hrRole.id}`)
      .set('authorization', sales())
      .send({ description: 'foreign role' })
      .expect(404);
    await request(app.getHttpServer())
      .delete(`/api/svc/me/roles/${hrRole.id}`)
      .set('authorization', sales())
      .expect(404);

    // Metadata and claim patterns use separate endpoints.
    const edited = await request(app.getHttpServer())
      .patch(`/api/svc/me/roles/${role.id}`)
      .set('authorization', sales())
      .send({ description: 'Sales editor' })
      .expect(200);
    expect(edited.body.description).toBe('Sales editor');

    await request(app.getHttpServer())
      .put(`/api/svc/me/roles/${role.id}/claims`)
      .set('authorization', sales())
      .send({ claimKeys: ['sales.deals.list', 'hr.employees.list'] })
      .expect(400);

    // restore the set for the assignment tests
    await request(app.getHttpServer())
      .put(`/api/svc/me/roles/${role.id}/claims`)
      .set('authorization', sales())
      .send({ claimKeys: ['sales.deals.list', 'sales.deals.update'] })
      .expect(200);
  });

  it('trusted client: assign only to related users; non-related and unknown get the same skip reason', async () => {
    const list = await request(app.getHttpServer())
      .get('/api/svc/me/roles?pageSize=100')
      .set('authorization', sales())
      .expect(200);
    const role = (list.body.items as Array<{ id: string; name: string }>).find((r) => r.name === 'sales_e2e-svc-sales-editor')!;

    const ghost = '00000000-0000-4000-8000-000000000000';
    const res = await request(app.getHttpServer())
      .post(`/api/svc/me/roles/${role.id}/assign`)
      .set('authorization', sales())
      .send({ userIds: [salesUserId, hrOnlyUserId, ghost] })
      .expect(200);
    const body = res.body as { assigned: number; assignedIds: string[]; skipped: Array<{ userId: string; reason: string }> };
    expect(body.assigned).toBe(1);
    expect(body.assignedIds).toEqual([salesUserId]);

    const hrSkip = body.skipped.find((s) => s.userId === hrOnlyUserId);
    const ghostSkip = body.skipped.find((s) => s.userId === ghost);
    expect(hrSkip?.reason).toBe('user is not related to this service');
    expect(ghostSkip?.reason).toBe(hrSkip?.reason);

    // no assignment row was created for the HR-only user
    expect(await prisma.userRole.count({ where: { userId: hrOnlyUserId, roleId: role.id } })).toBe(0);

    // user's claims view shows the role-sourced keys with provenance
    const claims = await request(app.getHttpServer())
      .get(`/api/svc/me/users/${salesUserId}/claims`)
      .set('authorization', sales())
      .expect(200);
    const fromRole = (claims.body as { claims: Array<{ claimKey: string; sourceType: string; sourceName: string }> }).claims.filter((c) =>
      c.sourceType === 'role',
    );
    expect(fromRole.map((c) => c.claimKey).sort()).toEqual(['sales.deals.list', 'sales.deals.update']);
    expect(fromRole[0]?.sourceName).toBe('sales_e2e-svc-sales-editor');

    // per-user roles read is open and scoped to related users
    const userRoles = await request(app.getHttpServer())
      .get(`/api/svc/me/users/${salesUserId}/roles`)
      .set('authorization', sales())
      .expect(200);
    expect((userRoles.body as Array<{ name: string }>).map((r) => r.name)).toContain('sales_e2e-svc-sales-editor');

    const nonRelated = await request(app.getHttpServer())
      .get(`/api/svc/me/users/${hrOnlyUserId}/roles`)
      .set('authorization', sales())
      .expect(401);
    expect(String(nonRelated.body.message)).toContain('not related');
  });

  it('trusted client: unassign is bounded to related users; delete removes the role', async () => {
    const list = await request(app.getHttpServer())
      .get('/api/svc/me/roles?pageSize=100')
      .set('authorization', sales())
      .expect(200);
    const role = (list.body.items as Array<{ id: string; name: string }>).find((r) => r.name === 'sales_e2e-svc-sales-editor')!;

    // non-related user → 404 before any assignment lookup
    const nonRelated = await request(app.getHttpServer())
      .delete(`/api/svc/me/roles/${role.id}/assign/${hrOnlyUserId}`)
      .set('authorization', sales())
      .expect(404);
    expect(String(nonRelated.body.message)).toContain('not related');

    await request(app.getHttpServer())
      .delete(`/api/svc/me/roles/${role.id}/assign/${salesUserId}`)
      .set('authorization', sales())
      .expect(204);

    await request(app.getHttpServer())
      .delete(`/api/svc/me/roles/${role.id}`)
      .set('authorization', sales())
      .expect(204);
    expect(await prisma.role.count({ where: { id: role.id } })).toBe(0);
  });
});
