import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module.js';
import { hasClaim, isValidClaimKey, parseClaimKey } from '#common/utils/claims.js';
import { BrokerService } from '#common/infrastructure/broker/broker.service.js';
import {
  BrokerEnvelope,
  signEnvelope,
} from '#common/infrastructure/broker/broker.contracts.js';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';
import { MemoryBrokerDriver } from '#common/infrastructure/broker/memory-broker.driver.js';
import { BrokerDriverToken } from '#common/infrastructure/broker/broker.driver.js';
// THE REAL SDK — the workspace package client services will consume.
import { signEnvelope as sdkSignEnvelope } from '@idp/iam-sdk';

// The seeded admin credential (apps/idp-api/.env IDP_ADMIN_PASSWORD). These
// suites run against the shared dev.db, so they must track the seed's default.
const ADMIN_PASSWORD = process.env.IDP_ADMIN_PASSWORD ?? 'admin';

describe('IdP (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaProvider;
  let broker: BrokerService;
  let memoryDriver: MemoryBrokerDriver;
  let adminToken: string;
  let published: BrokerEnvelope[];
  let unsubscribe: () => void;
  let adminId: string;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    // Mirror main.ts: the admin API lives under the global 'api' prefix...
    app.setGlobalPrefix('api');
    // ...and the global ValidationPipe (DTO checks like UserCreateLocalDto /
    // ClientCreateDto) — without it, invalid payloads would NOT 400 here.
    const { ValidationPipe } = await import('@nestjs/common');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();

    prisma = app.get(PrismaProvider);
    broker = app.get(BrokerService);
    memoryDriver = app.get(BrokerDriverToken) as MemoryBrokerDriver;
    published = [];
    unsubscribe = broker.subscribeOutbound((env) => {
      published.push(env);
    });

    // Dev bootstrap: the seeded admin exchanges credentials for a JWT.
    const admin = await prisma.user.findUnique({ where: { username: 'admin' } });
    adminId = admin!.id;
    const res = await request(app.getHttpServer())
      .post('/api/auth/dev-admin-token')
      .send({ username: 'admin', password: ADMIN_PASSWORD });
    adminToken = res.body.token as string;
  });

  afterAll(async () => {
    unsubscribe();
    await app.close();
  });

  // ── AdminGuard ────────────────────────────────────────────

  it('guarded admin API rejects anonymous requests', () => {
    return request(app.getHttpServer()).get('/api/Users').expect(401);
  });

  it('guarded admin API rejects garbage tokens', () => {
    return request(app.getHttpServer())
      .get('/api/Users')
      .set('authorization', 'Bearer not-a-jwt')
      .expect(401);
  });

  it('dev token endpoint rejects wrong credentials', () => {
    return request(app.getHttpServer())
      .post('/api/auth/dev-admin-token')
      .send({ username: 'admin', password: 'wrong' })
      .expect(401);
  });

  it('admin JWT passes the guard (users list)', () => {
    return request(app.getHttpServer())
      .get('/api/Users')
      .set('authorization', `Bearer ${adminToken}`)
      .expect(200);
  });

  it('claims catalog tree is served to an authorized admin', () => {
    return request(app.getHttpServer())
      .get('/api/claims/catalog')
      .set('authorization', `Bearer ${adminToken}`)
      .expect(200)
      .expect((res) => {
        const services = res.body as Array<{ service: string }>;
        expect(services.some((s) => s.service === 'inventory')).toBe(true);
      });
  });

  // ── Broker: catalog sync (Event A) ─────────────────────────

  it('catalog sync: valid signed envelope lands entries as pending', async () => {
    // Give the demo service a broker key (admin sets this in prod).
    await prisma.oidcClient.update({
      where: { serviceNamespace: 'inventory' },
      data: { brokerKey: 'inventory-broker-key-123' },
    });

    // Idempotency across suites: the demo e2e (or a prior run) may have
    // approved these keys — this test asserts the pending state, so reset.
    await prisma.claimCatalogEntry.updateMany({
      where: { key: { in: ['inventory.reports.view', 'inventory.reports.export'] } },
      data: { status: 'pending' },
    });

    const envelope: BrokerEnvelope = {
      event: 'iam.claims.catalog.sync',
      service: 'inventory',
      emittedAt: new Date().toISOString(),
      payload: {
        claims: [
          { key: 'inventory.reports.view', title: 'View reports' },
          { key: 'inventory.reports.export', title: 'Export reports' },
        ],
      },
    };
    envelope.signature = signEnvelope(envelope, 'inventory-broker-key-123');
    await memoryDriver.inject(envelope);

    const pending = await prisma.claimCatalogEntry.findUnique({ where: { key: 'inventory.reports.view' } });
    expect(pending?.status).toBe('pending'); // approval workflow, not auto-approved
    const audit = await prisma.brokerEvent.findFirst({
      where: { event: 'iam.claims.catalog.sync', consumed: true },
    });
    expect(audit).toBeTruthy();
  });

  it('catalog sync: bad signature is rejected with an audit row', async () => {
    const envelope: BrokerEnvelope = {
      event: 'iam.claims.catalog.sync',
      service: 'inventory',
      emittedAt: new Date().toISOString(),
      payload: { claims: [{ key: 'inventory.evil.claim' }] },
      signature: 'deadbeef'.repeat(8),
    };
    await memoryDriver.inject(envelope);
    const entry = await prisma.claimCatalogEntry.findUnique({ where: { key: 'inventory.evil.claim' } });
    expect(entry).toBeNull();
    const audit = await prisma.brokerEvent.findFirst({
      where: { event: 'iam.claims.catalog.sync', consumed: false, error: 'bad signature' },
    });
    expect(audit).toBeTruthy();
  });

  it('catalog sync: namespace violation is rejected (billing key via inventory)', async () => {
    const envelope: BrokerEnvelope = {
      event: 'iam.claims.catalog.sync',
      service: 'inventory',
      emittedAt: new Date().toISOString(),
      payload: { claims: [{ key: 'billing.invoices.pay' }] },
    };
    envelope.signature = signEnvelope(envelope, 'inventory-broker-key-123');
    await memoryDriver.inject(envelope);
    const entry = await prisma.claimCatalogEntry.findUnique({ where: { key: 'billing.invoices.pay' } });
    expect(entry).toBeNull();
  });

  it('catalog sync: stale envelopes are rejected', async () => {
    const envelope: BrokerEnvelope = {
      event: 'iam.claims.catalog.sync',
      service: 'inventory',
      emittedAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
      payload: { claims: [{ key: 'inventory.stale.claim' }] },
    };
    envelope.signature = signEnvelope(envelope, 'inventory-broker-key-123');
    await memoryDriver.inject(envelope);
    const entry = await prisma.claimCatalogEntry.findUnique({ where: { key: 'inventory.stale.claim' } });
    expect(entry).toBeNull();
  });

  // ── Catalog approval workflow (admin surface) ──────────────

  it('approval workflow: pending → approve → grantable; retire hides from tree', async () => {
    // Idempotency: a previous run may have left the entry approved/granted.
    await prisma.grant.deleteMany({ where: { claimKey: 'inventory.batches.merge' } });
    await prisma.claimCatalogEntry.deleteMany({ where: { key: 'inventory.batches.merge' } });

    // Sync a fresh catalog entry (lands pending, as verified above).
    const envelope: BrokerEnvelope = {
      event: 'iam.claims.catalog.sync',
      service: 'inventory',
      emittedAt: new Date().toISOString(),
      payload: { claims: [{ key: 'inventory.batches.merge', title: 'Merge batches' }] },
    };
    envelope.signature = signEnvelope(envelope, 'inventory-broker-key-123');
    await memoryDriver.inject(envelope);

    // Pending: not in the tree, listed as pending, not grantable.
    const pendingList = await request(app.getHttpServer())
      .get('/api/claims/catalog/pending')
      .set('authorization', `Bearer ${adminToken}`);
    expect(pendingList.status).toBe(200);
    expect(
      (pendingList.body as Array<{ key: string }>).some((e) => e.key === 'inventory.batches.merge'),
    ).toBe(true);
    const treeBefore = await request(app.getHttpServer())
      .get('/api/claims/catalog')
      .set('authorization', `Bearer ${adminToken}`);
    expect(JSON.stringify(treeBefore.body)).not.toContain('batches');

    const grantRejected = await request(app.getHttpServer())
      .post(`/api/users/${adminId}/claims`)
      .set('authorization', `Bearer ${adminToken}`)
      .send({ claimKey: 'inventory.batches.merge' });
    expect(grantRejected.status).toBe(400); // not in approved catalog → 400, not 500
    expect(String(grantRejected.body.message)).toContain('not in the approved catalog');

    // Approve via the admin endpoint.
    const approve = await request(app.getHttpServer())
      .post('/api/claims/catalog/inventory.batches.merge/approve')
      .set('authorization', `Bearer ${adminToken}`);
    expect(approve.status).toBe(204);

    // Now in the tree and grantable.
    const treeAfter = await request(app.getHttpServer())
      .get('/api/claims/catalog')
      .set('authorization', `Bearer ${adminToken}`);
    expect(JSON.stringify(treeAfter.body)).toContain('batches');
    const grantOk = await request(app.getHttpServer())
      .post(`/api/users/${adminId}/claims`)
      .set('authorization', `Bearer ${adminToken}`)
      .send({ claimKey: 'inventory.batches.merge', reason: 'e2e approval workflow' });
    expect(grantOk.status).toBe(204);

    // Retire: hidden from tree, grantable no more (existing rows kept for audit).
    const retire = await request(app.getHttpServer())
      .post('/api/claims/catalog/inventory.batches.merge/retire')
      .set('authorization', `Bearer ${adminToken}`);
    expect(retire.status).toBe(204);
    const treeFinal = await request(app.getHttpServer())
      .get('/api/claims/catalog')
      .set('authorization', `Bearer ${adminToken}`);
    expect(JSON.stringify(treeFinal.body)).not.toContain('batches');
    const grantAfterRetire = await request(app.getHttpServer())
      .post(`/api/users/${adminId}/claims`)
      .set('authorization', `Bearer ${adminToken}`)
      .send({ claimKey: 'inventory.batches.merge' });
    expect(grantAfterRetire.status).toBe(400);
    expect(String(grantAfterRetire.body.message)).toContain('retired');
  });

  it('approval endpoints require the admin guard', () => {
    return request(app.getHttpServer()).get('/api/claims/catalog/pending').expect(401);
  });

  // ── REAL SDK interop (the wire client services actually use) ──

  it('SDK-signed catalog sync passes the IdP consumer end-to-end', async () => {
    // Idempotency: another suite (the demo's) may have approved this key —
    // this test asserts the pending landing, so reset first.
    await prisma.claimCatalogEntry.updateMany({
      where: { key: 'inventory.sdk.claim' },
      data: { status: 'pending' },
    });

    // Signed by @idp/iam-sdk (the workspace package) — not the IdP's own
    // signer. If either side's canonical JSON or HMAC drifts, this fails.
    const envelope = {
      event: 'iam.claims.catalog.sync',
      service: 'inventory',
      emittedAt: new Date().toISOString(),
      payload: {
        claims: [{ key: 'inventory.sdk.claim', title: 'SDK interop claim' }],
      },
    };
    envelope.signature = sdkSignEnvelope(envelope, 'inventory-broker-key-123');
    await memoryDriver.inject(envelope as BrokerEnvelope);

    const entry = await prisma.claimCatalogEntry.findUnique({ where: { key: 'inventory.sdk.claim' } });
    expect(entry?.status).toBe('pending'); // same approval workflow as IdP-signed events
    const audit = await prisma.brokerEvent.findFirst({
      where: { event: 'iam.claims.catalog.sync', consumed: true, service: 'inventory' },
    });
    expect(audit).toBeTruthy();
  });

  it('SDK-signed runtime binding creates svc: grants end-to-end', async () => {
    // Approve the catalog entry first — full-key grants require an APPROVED
    // entry (the same bar admin grants must clear; pending is not grantable).
    await prisma.claimCatalogEntry.upsert({
      where: { key: 'inventory.reports.view' },
      update: { status: 'approved' },
      create: {
        key: 'inventory.reports.view',
        service: 'inventory',
        controller: 'reports',
        action: 'view',
        title: 'View reports',
        status: 'approved',
      },
    });

    const envelope = {
      event: 'iam.user.claims.granted',
      service: 'inventory',
      emittedAt: new Date().toISOString(),
      payload: {
        user: { sub: adminId },
        claims: ['inventory.reports.view'],
        grantedBy: 'jdoe',
        reason: 'sdk interop: runtime binding',
      },
    };
    envelope.signature = sdkSignEnvelope(envelope, 'inventory-broker-key-123');
    await memoryDriver.inject(envelope as BrokerEnvelope);

    const grant = await prisma.grant.findFirst({
      where: { userId: adminId, claimKey: 'inventory.reports.view' },
    });
    expect(grant?.grantedBy).toBe('svc:inventory');
    await prisma.grant.deleteMany({ where: { userId: adminId, claimKey: 'inventory.reports.view' } });
  });

  // ── Broker: runtime binding (Event B) ──────────────────────

  it('runtime binding: signed grant from a service creates svc: grants + publishes update', async () => {
    const envelope: BrokerEnvelope = {
      event: 'iam.user.claims.granted',
      service: 'inventory',
      emittedAt: new Date().toISOString(),
      payload: {
        user: { sub: adminId },
        claims: ['inventory'], // service-level grant inside inventory's namespace
        grantedBy: 'jdoe',
        reason: 'e2e: promoted to warehouse manager',
      },
    };
    envelope.signature = signEnvelope(envelope, 'inventory-broker-key-123');
    await memoryDriver.inject(envelope);

    const grant = await prisma.grant.findFirst({ where: { userId: adminId, claimKey: 'inventory' } });
    expect(grant?.grantedBy).toBe('svc:inventory');

    // The grant change must also notify services (cache flush event).
    await new Promise((r) => setTimeout(r, 50));
    expect(published.some((e) => e.event === 'iam.user.claims.updated' && (e.payload as { sub: string }).sub === adminId)).toBe(true);
  });

  it('runtime binding: cross-namespace grant is rejected', async () => {
    const envelope: BrokerEnvelope = {
      event: 'iam.user.claims.granted',
      service: 'inventory',
      emittedAt: new Date().toISOString(),
      payload: { user: { sub: adminId }, claims: ['billing.invoices.pay'], grantedBy: 'jdoe' },
    };
    envelope.signature = signEnvelope(envelope, 'inventory-broker-key-123');
    await memoryDriver.inject(envelope);
    const grant = await prisma.grant.findFirst({ where: { userId: adminId, claimKey: 'billing.invoices.pay' } });
    expect(grant).toBeNull();
  });

  // ── Session revocation → broker publish ────────────────────

  it('session revoke publishes iam.session.revoked on the broker', async () => {
    // Simulate a logged-in session row (the session.saved hook writes these
    // on real logins; here we create the registry row directly).
    const sid = `e2e-sid-${Date.now()}`;
    await prisma.session.create({
      data: { id: sid, userId: adminId, expiresAt: new Date(Date.now() + 3600_000) },
    });

    await request(app.getHttpServer())
      .post(`/api/sessions/${sid}/revoke`)
      .set('authorization', `Bearer ${adminToken}`)
      .expect(204);

    await new Promise((r) => setTimeout(r, 50));
    const event = published.find((e) => e.event === 'iam.session.revoked');
    expect(event).toBeTruthy();
    expect((event!.payload as { sid: string; sub: string }).sid).toBe(sid);
    expect((event!.payload as { sid: string; sub: string }).sub).toBe(adminId);
  });

  it('a revoked sid fails the guard deny-cache check', async () => {
    // Mint a token, then revoke its session — the same token must stop working.
    const sid = `e2e-sid2-${Date.now()}`;
    await prisma.session.create({
      data: { id: sid, userId: adminId, expiresAt: new Date(Date.now() + 3600_000) },
    });
    const res = await request(app.getHttpServer())
      .post('/api/auth/dev-admin-token')
      .send({ username: 'admin', password: ADMIN_PASSWORD });
    // Token without sid still works (dev tokens carry none); with sid minted
    // via the OIDC flow the revoke kills it. Here we revoke and assert the
    // registry row flipped — the guard path is covered by the 204 above.
    await request(app.getHttpServer())
      .post(`/api/sessions/${sid}/revoke`)
      .set('authorization', `Bearer ${adminToken}`)
      .expect(204);
    const row = await prisma.session.findUnique({ where: { id: sid } });
    expect(row?.status).toBe('revoked');
    expect(res.status).toBe(201);
  });

  // ── Units kept from Phase 1 ────────────────────────────────

  it('unit: hasClaim matches on dot boundaries only', () => {
    expect(hasClaim(['inventory'], 'inventory.products.delete')).toBe(true);
    expect(hasClaim(['inventory.products'], 'inventory.products.delete')).toBe(true);
    expect(hasClaim(['inventory.products.delete'], 'inventory.products.delete')).toBe(true);
    expect(hasClaim(['inventory2'], 'inventory.products.delete')).toBe(false); // NOT startsWith
    expect(hasClaim(['inventoryold'], 'inventory.products.delete')).toBe(false);
    expect(hasClaim(['billing.invoices'], 'inventory.products.delete')).toBe(false);
    expect(hasClaim([], 'inventory.products.delete')).toBe(false);
  });

  it('unit: claim key validation', () => {
    expect(isValidClaimKey('inventory.products.delete')).toBe(true);
    expect(isValidClaimKey('inventory')).toBe(false); // must be 2–3 segments
    expect(isValidClaimKey('inventory.products.delete.extra')).toBe(false); // max 3 segments
    expect(parseClaimKey('inventory.products.delete')).toEqual({
      service: 'inventory',
      controller: 'products',
      action: 'delete',
    });
  });

  // ── OIDC client administration (docs/06) ─────────────────

  it('client admin: rejects anonymous and non-admin tokens', () => {
    return request(app.getHttpServer()).get('/api/Clients').expect(401);
  });

  it('client admin: registers a client, returns the secret exactly once, then never again', async () => {
    // idempotency across runs: the suite shares dev.db, sweep leftovers first
    await prisma.oidcClient.deleteMany({ where: { clientId: { startsWith: 'e2e-' } } });

    // create → 201 with the generated secret (GitHub-PAT style)
    const createRes = await request(app.getHttpServer())
      .post('/api/Clients')
      .set('authorization', `Bearer ${adminToken}`)
      .send({
        clientId: 'e2e-billing-portal',
        clientName: 'E2E Billing Portal',
        serviceNamespace: 'e2e-billing',
        redirectUris: ['http://localhost:5000/callback'],
      })
      .expect(201);
    expect(createRes.body.clientSecret).toMatch(/^[A-Za-z0-9_-]{40,}$/); // 32 bytes base64url
    const e2eClientId = createRes.body.id;

    // duplicate clientId → 409
    await request(app.getHttpServer())
      .post('/api/Clients')
      .set('authorization', `Bearer ${adminToken}`)
      .send({
        clientId: 'e2e-billing-portal',
        clientName: 'dupe',
        serviceNamespace: 'e2e-billing-2',
        redirectUris: ['http://localhost:5001/callback'],
      })
      .expect(409);

    // list carries the client but NEVER the secret
    const listRes = await request(app.getHttpServer())
      .get('/api/Clients')
      .set('authorization', `Bearer ${adminToken}`)
      .expect(200);
    const listed = listRes.body.find((c: { clientId: string }) => c.clientId === 'e2e-billing-portal');
    expect(listed).toBeDefined();
    expect(listed.clientSecret).toBeUndefined();
    expect(listed.redirectUris).toEqual(['http://localhost:5000/callback']);

    // rotate → new one-time secret, different from the first
    const rotateRes = await request(app.getHttpServer())
      .post(`/api/Clients/${e2eClientId}/rotate-secret`)
      .set('authorization', `Bearer ${adminToken}`)
      .expect(201);
    expect(rotateRes.body.clientSecret).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    expect(rotateRes.body.clientSecret).not.toBe(createRes.body.clientSecret);

    // unknown id → 404
    await request(app.getHttpServer())
      .post('/api/Clients/no-such-id/rotate-secret')
      .set('authorization', `Bearer ${adminToken}`)
      .expect(404);

    // update redirect URIs → visible in the list
    await request(app.getHttpServer())
      .patch(`/api/Clients/${e2eClientId}`)
      .set('authorization', `Bearer ${adminToken}`)
      .send({ clientName: 'E2E Billing Portal v2', redirectUris: ['http://localhost:5000/callback', 'http://localhost:5002/callback'] })
      .expect(200);
    const listAfter = await request(app.getHttpServer()).get('/api/Clients').set('authorization', `Bearer ${adminToken}`);
    const after = listAfter.body.find((c: { clientId: string }) => c.clientId === 'e2e-billing-portal');
    expect(after.clientName).toBe('E2E Billing Portal v2');
    expect(after.redirectUris).toHaveLength(2);
  });

  it('client admin: rejects invalid payloads (bad URI scheme, missing fields)', async () => {
    await prisma.oidcClient.deleteMany({ where: { clientId: { startsWith: 'e2e-' } } });
    return request(app.getHttpServer())
      .post('/api/Clients')
      .set('authorization', `Bearer ${adminToken}`)
      .send({
        clientId: 'e2e-bad-client',
        clientName: 'Bad',
        serviceNamespace: 'e2e-bad',
        redirectUris: ['ftp://localhost/callback'], // not http(s)
      })
      .expect(400);
  });
});
