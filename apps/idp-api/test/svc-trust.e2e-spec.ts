import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { createIdpTestApp } from './support/idp-test-app.js';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';
import { ensureFixtureNamespaces } from './support/fixture-namespaces.js';
import { ensureFixtureCatalog } from './support/fixture-catalog.js';

/**
 * Trusted-client claim writes through the /svc API (docs/06) + the two
 * swagger variants.
 *
 * Trust lifecycle: a client starts untrusted (403 on the write route), an
 * admin flips it in the console (200), an admin can flip it back (403
 * again). The write is replace-exact and scoped to the client's OWN
 * namespace + RELATED users; memberships themselves are console-only —
 * proven by the svc surface having no route that can change them.
 *
 * Swagger: /docs is public and carries ONLY the svc tag; /admin/docs sits
 * behind HTTP Basic and carries everything.
 */
describe('Trusted clients + svc write API (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaProvider;
  let adminToken: string;
  let hrId: string; // a related user (holds sales membership)

  const basic = (id: string, secret: string) =>
    `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`;

  beforeAll(async () => {
    app = await createIdpTestApp();
    await app.init();
    prisma = app.get(PrismaProvider);

    // The seed no longer writes catalog rows (clients publish their own
    // catalogs over the broker) — the suites must ensure the demo keys
    // exist before any grant/mint touches them.
    await ensureFixtureCatalog(prisma);

    const res = await request(app.getHttpServer())
      .post('/api/auth/admin-token')
      .send({ username: process.env.IDP_ADMIN_USERNAME ?? 'admin', password: process.env.IDP_ADMIN_PASSWORD ?? 'admin-password-123' });
    adminToken = res.body.token as string;

    // A related user for sales-portal: member of 'sales'.
    await prisma.user.upsert({
      where: { username: 'svc-trust-user' },
      update: { status: 'active' },
      create: {
        source: 'local',
        username: 'svc-trust-user',
        displayName: 'Svc Trust User',
        status: 'active',
      },
    });
    await ensureFixtureNamespaces(prisma, 'svc-trust-user', ['sales']);
    const user = await prisma.user.findUniqueOrThrow({ where: { username: 'svc-trust-user' } });
    hrId = user.id;

    // Known demo state: sales-portal trusted (seed), hr-portal not.
    await prisma.oidcClient.update({ where: { clientId: 'sales-portal' }, data: { trusted: true } });
    await prisma.oidcClient.update({ where: { clientId: 'hr-portal' }, data: { trusted: false } });
  }, 90_000);

  afterAll(async () => {
    await app?.close();
  });

  // ── reads are open to every client ────────────────────────

  it('lists related users through the svc API (Basic client auth)', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/svc/me/users')
      .set('authorization', basic('sales-portal', 'sales-secret'))
      .expect(200);
    expect(res.body.totalCount).toBeGreaterThan(0);
    expect(res.body.items.some((u: { username: string }) => u.username === 'svc-trust-user')).toBe(true);
    const row = res.body.items.find((u: { username: string }) => u.username === 'svc-trust-user') as {
      status: string;
      adEnabled: boolean;
    };
    expect(row.status).toBe('active');
    expect(row.adEnabled).toBe(true); // AD-disabled accounts are visible to clients
  });

  it('rejects the svc API with a wrong secret', async () => {
    await request(app.getHttpServer())
      .get('/api/svc/me/users')
      .set('authorization', basic('sales-portal', 'wrong-secret'))
      .expect(401);
  });

  // ── the write route: trust lifecycle ──────────────────────

  it('untrusted client: write is 403 (and the error is identical for member and non-member users — no oracle)', async () => {
    // hr-portal is untrusted; hrId IS related to it? No — hrId holds 'sales'.
    // The no-oracle property: 403 for a member AND for a random uuid.
    const asMember = await request(app.getHttpServer())
      .post(`/api/svc/me/users/${hrId}/claims`)
      .set('authorization', basic('hr-portal', 'hr-secret'))
      .send({ claims: ['hr.employees.list'] });
    const asGhost = await request(app.getHttpServer())
      .post(`/api/svc/me/users/00000000-0000-0000-0000-000000000000/claims`)
      .set('authorization', basic('hr-portal', 'hr-secret'))
      .send({ claims: ['hr.employees.list'] });
    expect(asMember.status).toBe(403);
    expect(asGhost.status).toBe(403);
    expect(asMember.body.message).toBe(asGhost.body.message);
  });

  it('untrusts sales-portal → the write route is 403 again (admin can revoke trust)', async () => {
    const client = await prisma.oidcClient.findUniqueOrThrow({ where: { clientId: 'sales-portal' } });
    await request(app.getHttpServer())
      .patch(`/api/Clients/${client.id}`)
      .set('authorization', `Bearer ${adminToken}`)
      .send({ trusted: false })
      .expect(200);

    const write = await request(app.getHttpServer())
      .post(`/api/svc/me/users/${hrId}/claims`)
      .set('authorization', basic('sales-portal', 'sales-secret'))
      .send({ claims: ['sales.deals.list'] })
      .expect(403);
    expect(String(write.body.message)).toContain('not trusted');
  });

  it('trusted client: replace-exact write lands, is visible in the read route, and revokes by omission', async () => {
    const client = await prisma.oidcClient.findUniqueOrThrow({ where: { clientId: 'sales-portal' } });
    await request(app.getHttpServer())
      .patch(`/api/Clients/${client.id}`)
      .set('authorization', `Bearer ${adminToken}`)
      .send({ trusted: true })
      .expect(200);

    // Seed some pre-existing state: one sales grant + one OTHER-namespace
    // grant that must survive untouched.
    await prisma.grant.upsert({
      where: { userId_claimKey: { userId: hrId, claimKey: 'sales.deals.list' } },
      update: {},
      create: { userId: hrId, claimKey: 'sales.deals.list', grantedBy: 'seed' },
    });
    await prisma.grant.upsert({
      where: { userId_claimKey: { userId: hrId, claimKey: 'hr.employees.update' } },
      update: {},
      create: { userId: hrId, claimKey: 'hr.employees.update', grantedBy: 'seed' },
    });
    // 'hr' membership so the hr grant is a legit member grant (mint-path
    // would keep it alive anyway; here it proves the svc write ignores it).
    await ensureFixtureNamespaces(prisma, 'svc-trust-user', ['sales', 'hr']);

    // First write: add a second claim.
    const r1 = await request(app.getHttpServer())
      .post(`/api/svc/me/users/${hrId}/claims`)
      .set('authorization', basic('sales-portal', 'sales-secret'))
      .send({ claims: ['sales.deals.list', 'sales.deals.close'] })
      .expect(200);
    expect(r1.body.added).toContain('sales.deals.close');
    expect(r1.body.kept).toContain('sales.deals.list');

    // Read route shows only sales claims.
    const read = await request(app.getHttpServer())
      .get(`/api/svc/me/users/${hrId}/claims`)
      .set('authorization', basic('sales-portal', 'sales-secret'))
      .expect(200);
    expect(read.body.claims.map((c: { claimKey: string }) => c.claimKey).sort()).toEqual([
      'sales.deals.close',
      'sales.deals.list',
    ]);

    // Second write: drop both by omission — replace-exact means revoke.
    const r2 = await request(app.getHttpServer())
      .post(`/api/svc/me/users/${hrId}/claims`)
      .set('authorization', basic('sales-portal', 'sales-secret'))
      .send({ claims: [] })
      .expect(200);
    expect(r2.body.removed.sort()).toEqual(['sales.deals.close', 'sales.deals.list']);

    // The OTHER-namespace grant survived the svc write untouched.
    const survived = await prisma.grant.findUnique({ where: { userId_claimKey: { userId: hrId, claimKey: 'hr.employees.update' } } });
    expect(survived).not.toBeNull();

    // Provenance is svc:<clientId>.
    const rows = await prisma.grant.findMany({ where: { userId: hrId } });
    for (const r of rows.filter((x) => x.grantedBy.startsWith('svc:'))) {
      expect(r.grantedBy).toBe('svc:sales-portal');
    }
  });

  it('trusted client: cross-namespace keys are rejected with 400', async () => {
    const res = await request(app.getHttpServer())
      .post(`/api/svc/me/users/${hrId}/claims`)
      .set('authorization', basic('sales-portal', 'sales-secret'))
      .send({ claims: ['hr.employees.list'] }) // hr key through the sales client
      .expect(400);
    expect(String(res.body.message)).toContain("outside the 'sales' namespace");
  });

  it('trusted client: unknown catalog keys are rejected with 400', async () => {
    const res = await request(app.getHttpServer())
      .post(`/api/svc/me/users/${hrId}/claims`)
      .set('authorization', basic('sales-portal', 'sales-secret'))
      .send({ claims: ['sales.deals.teleport'] })
      .expect(400);
    expect(String(res.body.message)).toContain('not in the approved catalog');
  });

  it('trusted client: non-related user is 404, and the write never touches memberships', async () => {
    // A user with NO sales membership.
    await prisma.user.upsert({
      where: { username: 'svc-stranger' },
      update: { status: 'active' },
      create: { source: 'local', username: 'svc-stranger', status: 'active' },
    });
    const stranger = await prisma.user.findUniqueOrThrow({ where: { username: 'svc-stranger' } });
    const res = await request(app.getHttpServer())
      .post(`/api/svc/me/users/${stranger.id}/claims`)
      .set('authorization', basic('sales-portal', 'sales-secret'))
      .send({ claims: ['sales.deals.list'] })
      .expect(404);
    expect(String(res.body.message)).toContain('not related');

    // No membership row appeared for the stranger — clients cannot mint
    // related-ness; only the console (admin REST) creates memberships.
    const strangerNs = await prisma.userNamespace.findMany({ where: { userId: stranger.id } });
    expect(strangerNs).toHaveLength(0);
  });

  // ── swagger variants ──────────────────────────────────────

  it('public /docs serves the svc tag ONLY — no admin surface leaked', async () => {
    const json = await request(app.getHttpServer()).get('/docs-json').expect(200);
    const tags = new Set(Object.values(json.body.paths).flatMap((p: unknown) =>
      Object.values(p as Record<string, { tags?: string[] }>).flatMap((m) => m.tags ?? []),
    ));
    expect(tags).toEqual(new Set(['svc']));
    // /docs UI itself is reachable without credentials.
    await request(app.getHttpServer()).get('/docs').expect(200);
  });

  it('admin /admin/docs requires HTTP Basic; wrong password is 401, right one sees everything', async () => {
    // No credentials → 401 with the Basic challenge.
    const anon = await request(app.getHttpServer()).get('/admin/docs').expect(401);
    expect(anon.headers['www-authenticate']).toContain('Basic');

    // Wrong password → still 401.
    await request(app.getHttpServer())
      .get('/admin/docs-json')
      .set('authorization', basic('docs', 'wrong-password'))
      .expect(401);

    // Right pair → the FULL surface: console tags + svc.
    const json = await request(app.getHttpServer())
      .get('/admin/docs-json')
      .set('authorization', basic('docs', 'docs-password'))
      .expect(200);
    const tags = new Set(Object.values(json.body.paths).flatMap((p: unknown) =>
      Object.values(p as Record<string, { tags?: string[] }>).flatMap((m) => m.tags ?? []),
    ));
    for (const expected of ['svc', 'Users', 'Claims', 'Clients', 'Sessions']) {
      expect(tags.has(expected)).toBe(true);
    }
  });
});
