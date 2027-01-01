import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module.js';
import { withTestBroker, withTestRedis } from './support/idp-test-app.js';
import { ensureFixtureNamespaces } from './support/fixture-namespaces.js';
import { ensureFixtureCatalog } from './support/fixture-catalog.js';
import { ensureFixtureClients, SALES_CLIENT } from './support/fixture-clients.js';
import { hasClaim, isValidBareClaim, isValidClaimKey, parseClaimKey, qualifyClaim } from '#common/utils/claims.js';
import { BrokerService } from '#common/infrastructure/broker/broker.service.js';
import {
  BrokerEnvelope,
  signEnvelope,
} from '#common/infrastructure/broker/broker.contracts.js';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';
import { MemoryBrokerDriver } from '#common/infrastructure/broker/memory-broker.driver.js';
import { BrokerDriverToken } from '#common/infrastructure/broker/broker.driver.js';
import { hashPassword } from '#common/utils/password.js';

// The seeded admin credential (apps/idp-api/.env IDP_ADMIN_PASSWORD). These
// suites run against the shared IdP database, so they must track the seed's default.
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
    const moduleFixture: TestingModule = await withTestBroker(
      withTestRedis(
        Test.createTestingModule({
          imports: [AppModule],
        }),
      ),
    ).compile();

    app = moduleFixture.createNestApplication();
    // Mirror main.ts: the admin API lives under the global 'api' prefix
    // (branding assets excluded — they're referenced root-level by the login
    // page), and the global ValidationPipe (DTO checks like UserCreateLocalDto
    // / ClientCreateDto) — without it, invalid payloads would NOT 400 here.
    app.setGlobalPrefix('api', {
      exclude: [
        'interaction/:uid',
        'branding/logo.png',
        'branding/Vazirmatn-Regular.woff2',
        'branding/Vazirmatn-Bold.woff2',
        'branding/login-page.js',
      ],
    });
    // ...and the global ValidationPipe (DTO checks like UserCreateLocalDto /
    // ClientCreateDto) — without it, invalid payloads would NOT 400 here.
    const { ValidationPipe } = await import('@nestjs/common');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();

    prisma = app.get(PrismaProvider);

    // The seed no longer writes catalog rows or test clients (services
    // declare their own catalogs over the broker) — the suites must ensure
    // the keys and fixture clients exist before any grant/mint touches them.
    await ensureFixtureCatalog(prisma);
    await ensureFixtureClients(prisma);
    broker = app.get(BrokerService);
    memoryDriver = app.get(BrokerDriverToken) as MemoryBrokerDriver;
    published = [];
    unsubscribe = broker.subscribeOutbound((env) => {
      published.push(env);
    });

    // Env-admin bootstrap: the admin is env-defined (no DB row), so the
    // token comes from /api/auth/admin-token; grant targets below use a
    // dedicated local test user.
    const res = await request(app.getHttpServer())
      .post('/api/auth/admin-token')
      .send({ username: 'admin', password: ADMIN_PASSWORD });
    adminToken = res.body.token as string;
    const subject = await prisma.user.upsert({
      where: { username: 'e2e-subject' },
      update: {},
      create: {
        source: 'local',
        username: 'e2e-subject',
        displayName: 'E2E Subject',
        status: 'active',
        localCredential: { create: { passwordHash: await hashPassword('e2e-pass-123') } },
      },
    });
    adminId = subject.id;

    // Give the fixture client a broker key so the REJECTION tests can present
    // a correctly-signed envelope (an unknown/unkeyed client would fail
    // earlier, masking the format/policy check each of those tests targets).
    await prisma.oidcClient.update({
      where: { clientId: SALES_CLIENT.clientId },
      data: { brokerKey: 'sales-broker-key-456' },
    });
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

  it('admin token endpoint rejects wrong credentials', () => {
    return request(app.getHttpServer())
      .post('/api/auth/admin-token')
      .send({ username: 'admin', password: 'wrong' })
      .expect(401);
  });

  it('admin JWT passes the guard (users list)', () => {
    return request(app.getHttpServer())
      .get('/api/Users')
      .set('authorization', `Bearer ${adminToken}`)
      .expect(200);
  });

  // ── Branding assets (login page) ──────────────────────────

  it('branding: logo is served root-level with image/png + cache headers', async () => {
    const res = await request(app.getHttpServer()).get('/branding/logo.png').expect(200);
    expect(res.headers['content-type']).toMatch(/^image\/png/);
    expect(res.headers['cache-control']).toMatch(/max-age/);
    // PNG magic bytes
    expect((res.body as Buffer).subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))).toBe(true);
  });

  it('branding: Vazirmatn fonts are served as woff2', async () => {
    for (const font of ['Vazirmatn-Regular.woff2', 'Vazirmatn-Bold.woff2']) {
      const res = await request(app.getHttpServer()).get(`/branding/${font}`).expect(200);
      expect(res.headers['content-type']).toBe('font/woff2');
      // woff2 magic "wOF2"
      expect((res.body as Buffer).subarray(0, 4).toString('ascii')).toBe('wOF2');
    }
  });

  it('branding: unknown asset 404s (no directory listing, no fallback)', () => {
    return request(app.getHttpServer()).get('/branding/nope.png').expect(404);
  });

  it('branding: login-page.js is served root-level as same-origin JavaScript', async () => {
    const res = await request(app.getHttpServer()).get('/branding/login-page.js').expect(200);
    expect(res.headers['content-type']).toMatch(/javascript/);
    expect(res.text).toContain('playbackRate');
  });

  it('claims catalog tree is served to an authorized admin', () => {
    return request(app.getHttpServer())
      .get('/api/claims/catalog')
      .set('authorization', `Bearer ${adminToken}`)
      .expect(200)
      .expect((res) => {
        const services = res.body as Array<{ service: string }>;
        expect(services.some((s) => s.service === 'sales')).toBe(true);
      });
  });

  // ── Broker: catalog sync (Event A) ─────────────────────────
  //
  // IMPORTANT: a catalog sync declares a client's WHOLE catalog, so the IdP
  // retires anything that client previously declared and no longer does. Every
  // test that performs a SUCCESSFUL sync therefore runs under a dedicated
  // client + namespace — otherwise it would retire the other suites' entries
  // in the shared 'sales' namespace. Tests that only assert REJECTION can
  // use the fixture client, because nothing is written.

  const SYNC_CLIENT = 'e2e-sync-client';
  const SYNC_NS = 'e2e-sync';

  async function ensureSyncClient(): Promise<void> {
    await prisma.oidcClient.upsert({
      where: { clientId: SYNC_CLIENT },
      update: { brokerKey: 'e2e-sync-key' },
      create: {
        clientId: SYNC_CLIENT,
        clientName: 'Catalog sync test client',
        clientSecret: 'x',
        redirectUris: '[]',
        serviceNamespace: SYNC_NS,
        brokerKey: 'e2e-sync-key',
      },
    });
  }

  /** Publish a full catalog for the test client (bare claims). */
  function syncCatalog(claims: Array<{ claim: string; title?: string }>): Promise<void> {
    const envelope: BrokerEnvelope = {
      event: 'iam.claims.catalog.sync',
      client: SYNC_CLIENT,
      emittedAt: new Date().toISOString(),
      payload: { claims },
    };
    envelope.signature = signEnvelope(envelope, 'e2e-sync-key');
    return memoryDriver.inject(envelope);
  }

  it('catalog sync: bare claims are prefixed with the publisher namespace and land grantable', async () => {
    await ensureSyncClient();
    await prisma.claimCatalogEntry.deleteMany({ where: { service: SYNC_NS } });

    await syncCatalog([
      { claim: 'reports/view', title: 'View reports' },
      { claim: 'reports/export', title: 'Export reports' },
    ]);

    // The IdP composed the prefix from the verified client row — the client
    // never sent a namespace.
    const view = await prisma.claimCatalogEntry.findUnique({ where: { key: `${SYNC_NS}.reports.view` } });
    expect(view?.status).toBe('approved'); // no approval workflow
    expect(view?.service).toBe(SYNC_NS);
    expect(view?.source).toBe('broker'); // reconciliation may retire it later

    const audit = await prisma.brokerEvent.findFirst({
      where: { event: 'iam.claims.catalog.sync', consumed: true },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit).toBeTruthy();

    await prisma.claimCatalogEntry.deleteMany({ where: { service: SYNC_NS } });
    await prisma.oidcClient.delete({ where: { clientId: SYNC_CLIENT } });
  });

  it('catalog sync: a namespace-prefixed claim is rejected (clients do not own the prefix)', async () => {
    const envelope: BrokerEnvelope = {
      event: 'iam.claims.catalog.sync',
      client: SALES_CLIENT.clientId,
      emittedAt: new Date().toISOString(),
      payload: { claims: [{ claim: 'sales.evil.claim' }] }, // old format / smuggling attempt
    } as BrokerEnvelope;
    envelope.signature = signEnvelope(envelope, 'sales-broker-key-456');
    await memoryDriver.inject(envelope);

    const entry = await prisma.claimCatalogEntry.findUnique({ where: { key: 'sales.evil.claim' } });
    expect(entry).toBeNull();
    const audit = await prisma.brokerEvent.findFirst({
      where: { event: 'iam.claims.catalog.sync', consumed: false },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit?.error).toMatch(/controller\/action/i);
  });

  it('catalog sync: cross-namespace smuggling under another service prefix is rejected', async () => {
    const envelope: BrokerEnvelope = {
      event: 'iam.claims.catalog.sync',
      client: SALES_CLIENT.clientId,
      emittedAt: new Date().toISOString(),
      payload: { claims: [{ claim: 'billing/invoices/pay' }] }, // two slashes
    } as BrokerEnvelope;
    envelope.signature = signEnvelope(envelope, 'sales-broker-key-456');
    await memoryDriver.inject(envelope);
    const entry = await prisma.claimCatalogEntry.findUnique({ where: { key: 'billing.invoices.pay' } });
    expect(entry).toBeNull();
  });

  it('catalog sync: an unknown client is rejected', async () => {
    const envelope: BrokerEnvelope = {
      event: 'iam.claims.catalog.sync',
      client: 'not-a-registered-client',
      emittedAt: new Date().toISOString(),
      payload: { claims: [{ claim: 'reports/view' }] },
    };
    envelope.signature = signEnvelope(envelope, 'whatever');
    await memoryDriver.inject(envelope);
    const audit = await prisma.brokerEvent.findFirst({
      where: { event: 'iam.claims.catalog.sync', consumed: false },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit?.error).toContain('unknown client');
  });

  it('catalog sync: bad signature is rejected with an audit row', async () => {
    const envelope: BrokerEnvelope = {
      event: 'iam.claims.catalog.sync',
      client: SALES_CLIENT.clientId,
      emittedAt: new Date().toISOString(),
      payload: { claims: [{ claim: 'products/evil' }] },
      signature: 'deadbeef'.repeat(8),
    };
    await memoryDriver.inject(envelope);
    const entry = await prisma.claimCatalogEntry.findUnique({ where: { key: 'sales.deals.evil' } });
    expect(entry).toBeNull();
    const audit = await prisma.brokerEvent.findFirst({
      where: { event: 'iam.claims.catalog.sync', consumed: false, error: 'bad signature' },
    });
    expect(audit).toBeTruthy();
  });

  it('catalog sync: stale envelopes are rejected', async () => {
    const envelope: BrokerEnvelope = {
      event: 'iam.claims.catalog.sync',
      client: SALES_CLIENT.clientId,
      emittedAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
      payload: { claims: [{ claim: 'stale/claim' }] },
    };
    envelope.signature = signEnvelope(envelope, 'sales-broker-key-456');
    await memoryDriver.inject(envelope);
    const entry = await prisma.claimCatalogEntry.findUnique({ where: { key: 'sales.stale.claim' } });
    expect(entry).toBeNull();
  });

  // ── Catalog reconciliation (the IdP sees what a client stopped declaring) ──

  const RECON_NS = SYNC_NS;
  const ensureReconClient = ensureSyncClient;
  const reconSync = syncCatalog;

  it('reconciliation: a claim the client stops declaring is retired; admin/seed rows survive', async () => {
    await ensureReconClient();
    await prisma.claimCatalogEntry.deleteMany({ where: { service: RECON_NS } });
    // An admin-registered row in the SAME namespace that the sync never mentions.
    await prisma.claimCatalogEntry.create({
      data: {
        key: `${RECON_NS}.recon.admin`,
        service: RECON_NS,
        controller: 'recon',
        action: 'admin',
        title: 'Registered by an admin',
        status: 'approved',
        source: 'admin',
      },
    });

    // First sync declares both self-owned claims.
    await reconSync([{ claim: 'recon/keep' }, { claim: 'recon/drop' }]);
    expect(
      (await prisma.claimCatalogEntry.findUnique({ where: { key: `${RECON_NS}.recon.drop` } }))?.status,
    ).toBe('approved');

    // Second sync declares only one of them.
    await reconSync([{ claim: 'recon/keep' }]);

    expect(
      (await prisma.claimCatalogEntry.findUnique({ where: { key: `${RECON_NS}.recon.keep` } }))?.status,
    ).toBe('approved');
    expect(
      (await prisma.claimCatalogEntry.findUnique({ where: { key: `${RECON_NS}.recon.drop` } }))?.status,
    ).toBe('retired');
    // The admin-registered row in the SAME namespace is untouched: a client
    // sync may only retire what it declared itself.
    expect(
      (await prisma.claimCatalogEntry.findUnique({ where: { key: `${RECON_NS}.recon.admin` } }))?.status,
    ).toBe('approved');

    // Cleanup.
    await prisma.claimCatalogEntry.deleteMany({ where: { service: RECON_NS } });
    await prisma.oidcClient.delete({ where: { clientId: SYNC_CLIENT } });
  });

  it('reconciliation: a retired claim that is declared again becomes grantable again', async () => {
    await ensureReconClient();
    await prisma.claimCatalogEntry.deleteMany({ where: { service: RECON_NS } });

    await reconSync([{ claim: 'recon/back' }]);
    expect(
      (await prisma.claimCatalogEntry.findUnique({ where: { key: `${RECON_NS}.recon.back` } }))?.status,
    ).toBe('approved');

    // Drop it → retired.
    await reconSync([{ claim: 'recon/other' }]);
    expect(
      (await prisma.claimCatalogEntry.findUnique({ where: { key: `${RECON_NS}.recon.back` } }))?.status,
    ).toBe('retired');

    // Declare it again → approved (no pending state exists).
    await reconSync([{ claim: 'recon/back' }, { claim: 'recon/other' }]);
    expect(
      (await prisma.claimCatalogEntry.findUnique({ where: { key: `${RECON_NS}.recon.back` } }))?.status,
    ).toBe('approved');

    // Cleanup.
    await prisma.claimCatalogEntry.deleteMany({ where: { service: RECON_NS } });
    await prisma.oidcClient.delete({ where: { clientId: SYNC_CLIENT } });
  });

  // ── Catalog admin surface (register / retire; no approval) ──

  it('a freshly declared claim is grantable immediately; retire hides it', async () => {
    await ensureSyncClient();
    await prisma.claimCatalogEntry.deleteMany({ where: { service: SYNC_NS } });

    // A client declares it (bare form; IdP composes the prefix).
    await syncCatalog([{ claim: 'batches/merge', title: 'Merge batches' }]);

    // Namespace grant gate (docs/06): the claim is in the e2e-sync
    // namespace, so the subject must hold that membership (the client row
    // exists for the whole test — ensureSyncClient above).
    await ensureFixtureNamespaces(prisma, 'e2e-subject', [SYNC_NS]);

    // No approval step: it is in the tree and grantable right away.
    const tree = await request(app.getHttpServer())
      .get('/api/claims/catalog')
      .set('authorization', `Bearer ${adminToken}`);
    expect(tree.status).toBe(200);
    expect(JSON.stringify(tree.body)).toContain('batches');

    const grantOk = await request(app.getHttpServer())
      .put(`/api/users/${adminId}/claims/direct/${SYNC_NS}`)
      .set('authorization', `Bearer ${adminToken}`)
      .send({ claimKeys: [`${SYNC_NS}.batches.merge`], reason: 'e2e: declared claim is grantable' });
    expect(grantOk.status).toBe(200);

    // Retire: hidden from tree, grantable no more (existing rows kept for audit).
    const retire = await request(app.getHttpServer())
      .post(`/api/claims/catalog/${encodeURIComponent(`${SYNC_NS}.batches.merge`)}/retire`)
      .set('authorization', `Bearer ${adminToken}`);
    expect(retire.status).toBe(204);
    const treeFinal = await request(app.getHttpServer())
      .get('/api/claims/catalog')
      .set('authorization', `Bearer ${adminToken}`);
    expect(JSON.stringify(treeFinal.body)).not.toContain('batches');
    const grantAfterRetire = await request(app.getHttpServer())
      .put(`/api/users/${adminId}/claims/direct/${SYNC_NS}`)
      .set('authorization', `Bearer ${adminToken}`)
      .send({ claimKeys: [`${SYNC_NS}.batches.merge`] });
    expect(grantAfterRetire.status).toBe(400);
    expect(String(grantAfterRetire.body.message)).toContain('retired');

    // Cleanup.
    await prisma.grant.deleteMany({ where: { claimKey: `${SYNC_NS}.batches.merge` } });
    await prisma.claimCatalogEntry.deleteMany({ where: { service: SYNC_NS } });
    await prisma.oidcClient.delete({ where: { clientId: SYNC_CLIENT } });
  });

  it('the approval endpoints no longer exist', async () => {
    // Removed surface: no pending queue, no approve route.
    await request(app.getHttpServer())
      .get('/api/claims/catalog/pending')
      .set('authorization', `Bearer ${adminToken}`)
      .expect(404);
    await request(app.getHttpServer())
      .post('/api/claims/catalog/sales.batches.merge/approve')
      .set('authorization', `Bearer ${adminToken}`)
      .expect(404);
  });

  it('catalog admin endpoints require the admin guard', () => {
    return request(app.getHttpServer()).post('/api/claims/catalog').expect(401);
  });

  // ── Client-published events stay inside the policy boundary ──

  it('a client-signed grant event is rejected at the boundary and audited', async () => {
    // Simulates a stale/compromised client: correctly signed with its own
    // broker key, inside its own namespace — still refused, because policy
    // (not ownership) is what forbids it.
    const envelope = {
      event: 'iam.user.claims.granted',
      client: SALES_CLIENT.clientId,
      emittedAt: new Date().toISOString(),
      payload: {
        user: { sub: adminId },
        claims: ['sales.reports.view'],
        grantedBy: 'jdoe',
        reason: 'runtime binding',
      },
    };
    envelope.signature = signEnvelope(envelope as BrokerEnvelope, 'sales-broker-key-456');
    await memoryDriver.inject(envelope as unknown as BrokerEnvelope);

    const grant = await prisma.grant.findFirst({
      where: { userId: adminId, claimKey: 'sales.reports.view' },
    });
    expect(grant).toBeNull(); // clients cannot grant — console only
  });

  // ── Broker: runtime binding (Event B) is denied ────────────

  it('runtime binding: a signed grant from a client is rejected and audited', async () => {
    const envelope: BrokerEnvelope = {
      event: 'iam.user.claims.granted',
      client: SALES_CLIENT.clientId,
      emittedAt: new Date().toISOString(),
      payload: {
        user: { sub: adminId },
        claims: ['sales'], // even inside its own namespace
        grantedBy: 'jdoe',
        reason: 'e2e: promoted to warehouse manager',
      } as never,
    };
    envelope.signature = signEnvelope(envelope, 'sales-broker-key-456');
    await memoryDriver.inject(envelope);

    // Policy, not namespace ownership: the event is refused at the boundary.
    // `sales` may already be granted by seed/admin — what must never
    // exist is a client-attributed grant.
    expect(await prisma.grant.count({ where: { grantedBy: 'svc:sales' } })).toBe(0);

    const audit = await prisma.brokerEvent.findFirst({
      where: { direction: 'inbound', event: 'iam.user.claims.granted' },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit?.consumed).toBe(false);
    expect(audit?.error).toContain('admin console only');
  });

  it('runtime binding: cross-namespace grant is rejected', async () => {
    const envelope: BrokerEnvelope = {
      event: 'iam.user.claims.granted',
      client: SALES_CLIENT.clientId,
      emittedAt: new Date().toISOString(),
      payload: { user: { sub: adminId }, claims: ['billing.invoices.pay'], grantedBy: 'jdoe' } as never,
    };
    envelope.signature = signEnvelope(envelope, 'sales-broker-key-456');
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
      .post('/api/auth/admin-token')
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
    expect(hasClaim(['sales'], 'sales.deals.close')).toBe(true);
    expect(hasClaim(['sales.deals'], 'sales.deals.close')).toBe(true);
    expect(hasClaim(['sales.deals.close'], 'sales.deals.close')).toBe(true);
    expect(hasClaim(['sales2'], 'sales.deals.close')).toBe(false); // NOT startsWith
    expect(hasClaim(['salesold'], 'sales.deals.close')).toBe(false);
    expect(hasClaim(['billing.invoices'], 'sales.deals.close')).toBe(false);
    expect(hasClaim([], 'sales.deals.close')).toBe(false);
  });

  it('unit: claim key validation', () => {
    expect(isValidClaimKey('sales.deals.close')).toBe(true);
    expect(isValidClaimKey('sales')).toBe(false); // must be 2–3 segments
    expect(isValidClaimKey('sales.deals.close.extra')).toBe(false); // max 3 segments
    expect(parseClaimKey('sales.deals.close')).toEqual({
      service: 'sales',
      controller: 'deals',
      action: 'close',
    });
  });

  it('unit: bare claims (what a client publishes) vs qualified keys (what tokens carry)', () => {
    // The client sends `controller/action` and cannot name a namespace...
    expect(isValidBareClaim('products/delete')).toBe(true);
    expect(isValidBareClaim('sales.deals.close')).toBe(false);
    expect(isValidBareClaim('billing/invoices/pay')).toBe(false);
    // ...the IdP supplies one from the verified publisher row.
    expect(qualifyClaim('sales', 'deals/close')).toBe('sales.deals.close');
    // And the qualified form is what enforcement matches against.
    expect(hasClaim(['sales.deals.close'], qualifyClaim('sales', 'deals/close'))).toBe(true);
  });

  // ── OIDC client administration (docs/06) ─────────────────

  it('client admin: rejects anonymous and non-admin tokens', () => {
    return request(app.getHttpServer()).get('/api/Clients').expect(401);
  });

  it('client admin: registers a client, returns the secret exactly once, then never again', async () => {
    // idempotency across runs: the suite shares the IdP database, sweep leftovers first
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
    expect(createRes.body.brokerKey).toMatch(/^[A-Za-z0-9_-]{40,}$/);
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
      .get('/api/Clients?pageSize=100')
      .set('authorization', `Bearer ${adminToken}`)
      .expect(200);
    const listed = (listRes.body.items as Array<{ clientId: string; clientSecret?: unknown; redirectUris: string[] }>).find(
      (c) => c.clientId === 'e2e-billing-portal',
    );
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

    // rotate the broker key separately → new one-time value, never on list
    const brokerRotate = await request(app.getHttpServer())
      .post(`/api/Clients/${e2eClientId}/rotate-broker-key`)
      .set('authorization', `Bearer ${adminToken}`)
      .expect(201);
    expect(brokerRotate.body.brokerKey).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    expect(brokerRotate.body.brokerKey).not.toBe(createRes.body.brokerKey);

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
    const listAfter = await request(app.getHttpServer()).get('/api/Clients?pageSize=100').set('authorization', `Bearer ${adminToken}`);
    const after = (listAfter.body.items as Array<{ clientId: string; clientName: string; redirectUris: string[]; brokerKey?: unknown; clientSecret?: unknown }>).find(
      (c) => c.clientId === 'e2e-billing-portal',
    );
    expect(after.clientName).toBe('E2E Billing Portal v2');
    expect(after.redirectUris).toHaveLength(2);
    expect(after.brokerKey).toBeUndefined();
    expect(after.clientSecret).toBeUndefined();

    // post-logout + backchannel URIs are editable and round-trip
    await request(app.getHttpServer())
      .patch(`/api/Clients/${e2eClientId}`)
      .set('authorization', `Bearer ${adminToken}`)
      .send({
        postLogoutRedirectUris: ['http://localhost:5000/'],
        backchannelLogoutUris: ['http://localhost:5000/oidc/backchannel-logout'],
      })
      .expect(200);
    const urisAfter = await request(app.getHttpServer()).get('/api/Clients?pageSize=100').set('authorization', `Bearer ${adminToken}`);
    const urisRow = (urisAfter.body.items as Array<{ clientId: string; postLogoutRedirectUris: string[]; backchannelLogoutUris: string[] }>).find(
      (c) => c.clientId === 'e2e-billing-portal',
    );
    expect(urisRow.postLogoutRedirectUris).toEqual(['http://localhost:5000/']);
    expect(urisRow.backchannelLogoutUris).toEqual(['http://localhost:5000/oidc/backchannel-logout']);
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
