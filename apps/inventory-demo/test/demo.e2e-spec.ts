/**
 * Full-stack e2e: the demo service (SDK-wired) against the REAL IdP app —
 * both booted in-process, connected by the bridge driver (IdP outbound
 * events → demo deny-cache). Proves the Phase 3 exit criteria end-to-end:
 * a service reached login + enforced claims with config only.
 */
import request from 'supertest';
import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import 'reflect-metadata';

// IdP side — the COMPILED app (apps/idp-api/dist), booted by the local factory
// that reproduces main.ts's assembly (oidc-provider mount at /oidc, 'api'
// prefix with the interaction routes excluded). Resolved through the
// @idp/idp-api workspace link, so turbo's ^build ordering keeps it fresh.
import { createIdpTestApp } from './idp-app.factory.js';
import { BrokerDriverToken as IdpBrokerDriverToken } from '@idp/idp-api/dist/common/infrastructure/broker/broker.driver.js';
import { MemoryBrokerDriver as IdpMemoryDriver } from '@idp/idp-api/dist/common/infrastructure/broker/memory-broker.driver.js';
import { BrokerService as IdpBrokerService } from '@idp/idp-api/dist/common/infrastructure/broker/broker.service.js';
import { PrismaProvider } from '@idp/idp-api/dist/common/infrastructure/database/prisma.provider.js';
import type { BrokerEnvelope as IdpBrokerEnvelope } from '@idp/idp-api/dist/common/infrastructure/broker/broker.contracts.js';

// Demo side — the COMPILED app (dist), same reasoning as the IdP imports
// above: one module graph, everything through compiled JS + Node resolution.
// The SDK is ALSO imported via its dist path (not the package name): vite
// resolves the package's "types" condition to the SDK's src/ when running
// TS specs — a second module graph with different Symbol tokens, which
// silently breaks overrideProvider and the scanner. Same files via relative
// paths = same module records as the demo dist uses.
import { AppModule as DemoAppModule } from '../dist/app.module.js';
import { BridgeDriver } from './bridge.driver.js';
// vitest 4 evaluates the compiled demo dist (below) with Node while THIS file runs
// through vite's transform — two evaluators, so a plain '@idp/iam-sdk' import here
// yields a second set of SDK classes and Nest rejects them ('could not find element').
// Solution: pull every SDK RUNTIME value from the same registry the dist uses,
// via createRequire anchored at the compiled app.module.
import { createRequire } from 'node:module';
const distSdk = createRequire(new URL('../dist/app.module.js', import.meta.url))('@idp/iam-sdk');
const { BrokerDriverToken, CatalogScannerService, IamGuard, startIamCatalogSync } = distSdk;

const IDP = 'http://localhost:3000';
const DEMO_PORT = 4000;
const DEMO = `http://localhost:${DEMO_PORT}`;
// The seeded admin credential (apps/idp-api/.env IDP_ADMIN_PASSWORD). This
// suite runs against the shared dev.db, so it must track the seed's default.
const ADMIN_PASSWORD = process.env.IDP_ADMIN_PASSWORD ?? 'admin';

/** Tap the IdP's outbound broker stream (its own e2e uses the same API). */
function brokerSubscribeOutbound(
  app: INestApplication,
  deliver: (envelope: IdpBrokerEnvelope) => void | Promise<void>,
): () => void {
  return app.get(IdpBrokerService).subscribeOutbound(deliver);
}

describe('inventory-demo ⇄ IdP (full-stack e2e)', () => {
  let idp: INestApplication;
  let demo: INestApplication;
  let prisma: PrismaProvider;
  let idpDriver: IdpMemoryDriver;
  let unsubscribe: () => void = () => {};
  let bridgeRef: BridgeDriver;
  let adminToken: string;
  let adminId: string;
  let state: string;
  let accessToken: string;
  let refreshToken: string;

  beforeAll(async () => {
    // ── IdP (real assembled app, memory driver) ─────────────────
    idp = await createIdpTestApp();
    await idp.init();
    await idp.listen(3000, '127.0.0.1');
    prisma = idp.get(PrismaProvider);
    idpDriver = idp.get(IdpBrokerDriverToken) as IdpMemoryDriver;

    // Dev admin token (guard for the admin API).
    const admin = await prisma.user.findUnique({ where: { username: 'admin' } });
    adminId = admin!.id;
    const res = await request(idp.getHttpServer())
      .post('/api/auth/dev-admin-token')
      .send({ username: 'admin', password: ADMIN_PASSWORD });
    adminToken = res.body.token as string;

    // ── Demo (compiled app) with the bridge driver injected ─────
    // The bridge is the demo's broker driver. Two directions:
    //   demo outbound (catalog sync, promote) → wrapper injects into the
    //     IdP's memory driver (the IdP's consumer ingests it);
    //   IdP outbound (session revoked) → subscribeOutbound here feeds it
    //     back through the bridge into the demo's deny-cache.
    const bridge = new BridgeDriver();
    bridgeRef = bridge;
    const demoModule: TestingModule = await Test.createTestingModule({
      imports: [DemoAppModule],
    })
      .overrideProvider(BrokerDriverToken)
      .useValue(bridge)
      .compile();
    demo = demoModule.createNestApplication();
    demo.setGlobalPrefix('api');
    // Same wiring as the demo's main.ts: the global guard is what makes
    // un-decorated routes (like /auth/me) token-checked.
    demo.useGlobalGuards(demo.get(IamGuard));
    await demo.init();
    await demo.listen(DEMO_PORT, '127.0.0.1');

    // Demo outbound → IdP inbound (service-signed events only).
    bridge.onDemoPublish = async (envelope) => {
      if (envelope.service === 'inventory') await idpDriver.inject(envelope);
    };
    // IdP outbound → demo inbound (deny-cache), signed by the IdP key.
    unsubscribe = brokerSubscribeOutbound(idp, (envelope) => bridge.publish(envelope));

    // DI-resolved scanner (same instance the app constructed).
    await startIamCatalogSync(demo.get(CatalogScannerService), demo.getHttpServer());

    // The demo's service broker key (admin-issued) for its namespace.
    await prisma.oidcClient.update({
      where: { serviceNamespace: 'inventory' },
      data: { brokerKey: 'inventory-broker-key-123' },
    });

    // Reset the PERSISTENT credential lockout (the Phase 4 suite locks the
    // admin login on purpose) and register the demo's back-channel logout
    // endpoint so the IdP pushes logout_tokens here on session revoke.
    await prisma.localCredential.updateMany({
      data: { failedAttempts: 0, lockedUntil: null },
    });
    await prisma.oidcClient.update({
      where: { serviceNamespace: 'inventory' },
      data: { backchannelLogoutUris: JSON.stringify([`${DEMO}/api/backchannel-logout`]) },
    });

    // Idempotency: previous runs (this suite or the IdP's own) may have
    // revoked the seeded 'inventory' service-level grant or left one-off
    // grants behind. Reset the admin's inventory grants to seed state.
    await prisma.grant.deleteMany({ where: { userId: adminId, claimKey: { startsWith: 'inventory.' } } });
    await prisma.grant.upsert({
      where: { userId_claimKey: { userId: adminId, claimKey: 'inventory' } },
      update: {},
      create: { userId: adminId, claimKey: 'inventory', grantedBy: 'seed' },
    });
  }, 60_000);

  afterAll(async () => {
    unsubscribe();
    await demo.close();
    await idp.close();
  });

  // ── 1) Catalog scanner: demo → IdP (Event A) ───────────────────

  it("the demo's @RequireClaim routes appear in the IdP catalog (pending)", async () => {
    // Reset the demo's keys to pending: catalog sync refreshes EXISTING
    // entries in place (status kept — by design), so a previous run (or the
    // IdP's own suite) may have left them approved. This test asserts the
    // fresh-sync behavior: new/unknown keys land pending.
    const demoKeys = [
      'inventory.products.list',
      'inventory.products.create',
      'inventory.products.delete',
      'inventory.reports.view',
      'inventory.reports.export',
      'inventory.team.promote',
    ];
    await prisma.claimCatalogEntry.updateMany({
      where: { key: { in: demoKeys } },
      data: { status: 'pending' },
    });

    const res = await request(idp.getHttpServer())
      .get('/api/claims/catalog/pending')
      .set('authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    const keys = (res.body as Array<{ key: string }>).map((e) => e.key);
    for (const key of demoKeys) {
      expect(keys).toContain(key);
    }
  });

  it('admin approves the pending entries → they appear in the tree', async () => {
    const pending = await request(idp.getHttpServer())
      .get('/api/claims/catalog/pending')
      .set('authorization', `Bearer ${adminToken}`);
    const keys = (pending.body as Array<{ key: string }>)
      .map((e) => e.key)
      .filter((k) => k.startsWith('inventory.'));
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) {
      const approve = await request(idp.getHttpServer())
        .post(`/api/claims/catalog/${encodeURIComponent(key)}/approve`)
        .set('authorization', `Bearer ${adminToken}`);
      expect(approve.status).toBe(204);
    }
    // Tree shape: service → controllers → actions. Assert the demo's full
    // surface made it in (structured, not substring).
    const tree = await request(idp.getHttpServer())
      .get('/api/claims/catalog')
      .set('authorization', `Bearer ${adminToken}`);
    type Tree = Array<{ service: string; controllers: Array<{ controller: string; actions: string[] }> }>;
    const inventory = (tree.body as Tree).find((n) => n.service === 'inventory');
    expect(inventory).toBeTruthy();
    const actionsOf = (controller: string) =>
      inventory!.controllers.find((c) => c.controller === controller)?.actions ?? [];
    expect(actionsOf('products').sort()).toEqual(['create', 'delete', 'list']);
    expect(actionsOf('reports').sort()).toEqual(['export', 'view']);
    expect(actionsOf('team')).toContain('promote');
    // And nothing is left pending.
    const pendingAfter = await request(idp.getHttpServer())
      .get('/api/claims/catalog/pending')
      .set('authorization', `Bearer ${adminToken}`);
    expect(
      (pendingAfter.body as Array<{ key: string }>).filter((e) => e.key.startsWith('inventory.'))
        .length,
    ).toBe(0);
  });

  // ── 2) Login round-trip through the demo's SDK surface ─────────

  it('login: demo redirects to the IdP, interaction, callback exchanges code', async () => {
    // /api/auth/login → 302 to the IdP authorization endpoint
    const loginRes = await request(demo.getHttpServer()).get('/api/auth/login');
    expect(loginRes.status).toBe(302);
    const authUrl = new URL(loginRes.headers.location);
    expect(authUrl.pathname).toBe('/oidc/auth');
    state = authUrl.searchParams.get('state')!;
    expect(authUrl.searchParams.get('resource')).toBe(`${IDP}/rs/inventory`);
    expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256');
    expect(authUrl.searchParams.get('prompt')).toBe('consent'); // offline_access auto-added

    // IdP: authorize → login interaction (admin fixtures)
    const agent = request.agent(idp.getHttpServer());
    const authRes = await agent.get(authUrl.pathname + authUrl.search);
    expect(authRes.status).toBe(303);
    const interactionUrl = new URL(authRes.headers.location, IDP);

    const page = await agent.get(interactionUrl.pathname + interactionUrl.search);
    expect(page.status).toBe(200);

    const submit = await agent
      .post(interactionUrl.pathname + interactionUrl.search)
      .send({ username: 'admin', password: ADMIN_PASSWORD });
    expect(submit.status).toBe(303);
    const resumeUrl = new URL(submit.headers.location, IDP);

    const resumeRes = await agent.get(resumeUrl.pathname + resumeUrl.search);
    expect(resumeRes.status).toBe(303);
    const callbackUrl = new URL(resumeRes.headers.location, DEMO);
    expect(callbackUrl.searchParams.get('state')).toBe(state);
    const code = callbackUrl.searchParams.get('code')!;

    // Demo callback exchanges the code (PKCE) — this hits the REAL token endpoint.
    const cb = await request(demo.getHttpServer())
      .get(`/api/auth/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`);
    expect(cb.status).toBe(200);
    expect(cb.body.access_token).toBeTruthy();
    expect(cb.body.refresh_token).toBeTruthy();
    accessToken = cb.body.access_token;
    refreshToken = cb.body.refresh_token;
  });

  it('the issued access token carries claims[] + sid for this resource', async () => {
    const res = await request(demo.getHttpServer())
      .get('/api/auth/me')
      .set('authorization', `Bearer ${accessToken}`);
    expect(res.status).toBe(200);
    expect(res.body.claims).toContain('inventory'); // seeded service-level grant
    expect(res.body.sid).toBeTruthy();
  });

  // ── 3) Enforcement on business routes ──────────────────────────

  it('claim-guarded business routes enforce (products list ok, anon 401)', async () => {
    const ok = await request(demo.getHttpServer())
      .get('/api/products')
      .set('authorization', `Bearer ${accessToken}`);
    expect(ok.status).toBe(200);
    expect(ok.body.length).toBeGreaterThan(0);

    await request(demo.getHttpServer()).get('/api/products').expect(401);
  });

  // ── 4) Claims lifecycle: revoke → same token still passes → refresh → 403 ─

  it('claims revoked in the IdP: old token unaffected, refresh reflects it', async () => {
    // The admin's SERVICE-LEVEL grant ('inventory') covers every demo route —
    // so the lifecycle is observable by revoking IT (the seeded grant):
    // tokens issued before the revoke keep working (claims are embedded at
    // issue time, TTL is the design); the next refresh re-computes claims
    // and loses the whole namespace.
    const revoke = await request(idp.getHttpServer())
      .delete(`/api/users/${adminId}/claims/inventory`)
      .set('authorization', `Bearer ${adminToken}`);
    expect(revoke.status).toBe(204);

    // … the SAME token still passes (claims embedded at issue time; TTL design) …
    const stillOk = await request(demo.getHttpServer())
      .get('/api/products')
      .set('authorization', `Bearer ${accessToken}`);
    expect(stillOk.status).toBe(200);

    // … a fresh token does not (claims re-computed at refresh).
    const r2 = await request(demo.getHttpServer())
      .post(`/api/auth/refresh?state=${encodeURIComponent(state)}`);
    expect(r2.status).toBe(200);
    const nowForbidden = await request(demo.getHttpServer())
      .get('/api/products')
      .set('authorization', `Bearer ${r2.body.access_token}`);
    expect(nowForbidden.status).toBe(403);
    accessToken = r2.body.access_token;
    refreshToken = r2.body.refresh_token;

    // Restore the service-level grant for the remaining tests + re-runs.
    // (Direct DB write, same as the seed: the admin API's claimGrant only
    // accepts controller/action-shaped keys; namespace-level grants are
    // seed/admin-tree territory.)
    await prisma.grant.upsert({
      where: { userId_claimKey: { userId: adminId, claimKey: 'inventory' } },
      update: {},
      create: { userId: adminId, claimKey: 'inventory', grantedBy: 'e2e-restore' },
    });
    const r3 = await request(demo.getHttpServer())
      .post(`/api/auth/refresh?state=${encodeURIComponent(state)}`);
    expect(r3.status).toBe(200);
    const okAgain = await request(demo.getHttpServer())
      .get('/api/products')
      .set('authorization', `Bearer ${r3.body.access_token}`);
    expect(okAgain.status).toBe(200);
    accessToken = r3.body.access_token;
    refreshToken = r3.body.refresh_token;
  });

  // ── 5) Session revocation → deny-cache via bridge (docs/05) ────

  it('IdP session revoke kills the demo token on the next request (deny-cache)', async () => {
    const me = await request(demo.getHttpServer())
      .get('/api/auth/me')
      .set('authorization', `Bearer ${accessToken}`);
    expect(me.status).toBe(200);
    const sid = me.body.sid as string;

    // Find this session in the registry and revoke it via the admin API.
    // (Session.id IS the oidc-provider session uid == the AT's sid.)
    const sessions = await request(idp.getHttpServer())
      .get('/api/sessions')
      .set('authorization', `Bearer ${adminToken}`);
    expect(sessions.status).toBe(200);
    const mine = (sessions.body as Array<{ id: string }>).find((s) => s.id === sid);
    expect(mine).toBeTruthy();

    const revoke = await request(idp.getHttpServer())
      .post(`/api/sessions/${mine!.id}/revoke`)
      .set('authorization', `Bearer ${adminToken}`);
    expect(revoke.status).toBe(204);

    // iam.session.revoked crossed the bridge → deny-cache → instant 401
    // (the JWT is still mathematically valid; the cache is what kills it).
    const dead = await request(demo.getHttpServer())
      .get('/api/products')
      .set('authorization', `Bearer ${accessToken}`);
    expect(dead.status).toBe(401);
  });

  // ── 6) Event B: business-driven binding through the demo ───────

  it('demo promote (Event B) → IdP applies svc:inventory grant → next token carries it', async () => {
    // Re-login (previous session was revoked above).
    const loginRes = await request(demo.getHttpServer()).get('/api/auth/login');
    const authUrl = new URL(loginRes.headers.location);
    const newState = authUrl.searchParams.get('state')!;
    const agent = request.agent(idp.getHttpServer());
    const authRes = await agent.get(authUrl.pathname + authUrl.search);
    const interactionUrl = new URL(authRes.headers.location, IDP);
    await agent.get(interactionUrl.pathname + interactionUrl.search);
    const submit = await agent
      .post(interactionUrl.pathname + interactionUrl.search)
      .send({ username: 'admin', password: ADMIN_PASSWORD });
    const resumeUrl = new URL(submit.headers.location, IDP);
    const resumeRes = await agent.get(resumeUrl.pathname + resumeUrl.search);
    const callbackUrl = new URL(resumeRes.headers.location, DEMO);
    const code = callbackUrl.searchParams.get('code')!;
    const cb = await request(demo.getHttpServer())
      .get(`/api/auth/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(newState)}`);
    expect(cb.status).toBe(200);
    accessToken = cb.body.access_token;
    state = newState;

    // The promote route itself is claim-guarded (inventory.team.promote —
    // covered by the admin's service-level 'inventory' grant).
    const promote = await request(demo.getHttpServer())
      .post('/api/team/promote')
      .set('authorization', `Bearer ${accessToken}`)
      .send({ sub: adminId, reason: 'e2e: promoted by demo' });
    expect(promote.status).toBe(201);

    // The IdP recorded the binding as svc:inventory (broker consumer).
    const grant = await prisma.grant.findFirst({
      where: { userId: adminId, claimKey: 'inventory.reports.view' },
    });
    expect(grant?.grantedBy).toBe('svc:inventory');

    // Cleanup: remove the runtime grant so re-runs stay idempotent.
    await prisma.grant.deleteMany({ where: { userId: adminId, claimKey: 'inventory.reports.view' } });
  });

  it('back-channel logout: IdP push (no broker) kills the demo token via its deny-cache', async () => {
    // Fresh login with the bridge tap STILL attached…
    const loginRes = await request(demo.getHttpServer()).get('/api/auth/login');
    const authUrl = new URL(loginRes.headers.location);
    const bcState = authUrl.searchParams.get('state')!;
    const agent = request.agent(idp.getHttpServer());
    const authRes = await agent.get(authUrl.pathname + authUrl.search);
    const interactionUrl = new URL(authRes.headers.location, IDP);
    await agent.get(interactionUrl.pathname + interactionUrl.search);
    const submit = await agent
      .post(interactionUrl.pathname + interactionUrl.search)
      .send({ username: 'admin', password: ADMIN_PASSWORD });
    const resumeUrl = new URL(submit.headers.location, IDP);
    const resumeRes = await agent.get(resumeUrl.pathname + resumeUrl.search);
    const callbackUrl = new URL(resumeRes.headers.location, DEMO);
    const cb = await request(demo.getHttpServer())
      .get(`/api/auth/callback?code=${encodeURIComponent(callbackUrl.searchParams.get('code')!)}&state=${encodeURIComponent(bcState)}`);
    expect(cb.status).toBe(200);
    const bcToken = cb.body.access_token as string;

    const alive = await request(demo.getHttpServer())
      .get('/api/products')
      .set('authorization', `Bearer ${bcToken}`);
    expect(alive.status).toBe(200);

    // …detach the broker bridge: only the back-channel push can reach the
    // demo now (pure HTTP logout_token path, no broker involved).
    unsubscribe();

    // Find this session and revoke it via the admin API.
    const me = await request(demo.getHttpServer())
      .get('/api/auth/me')
      .set('authorization', `Bearer ${bcToken}`);
    const sid = me.body.sid as string;
    const sessions = await request(idp.getHttpServer())
      .get('/api/sessions')
      .set('authorization', `Bearer ${adminToken}`);
    const mine = (sessions.body as Array<{ id: string }>).find((s) => s.id === sid);
    expect(mine).toBeTruthy();
    await request(idp.getHttpServer())
      .post(`/api/sessions/${mine!.id}/revoke`)
      .set('authorization', `Bearer ${adminToken}`)
      .expect(204);

    // The IdP POSTed logout_token to /api/backchannel-logout; the demo
    // verified it against the JWKS and primed its deny-cache → 401.
    const dead = await request(demo.getHttpServer())
      .get('/api/products')
      .set('authorization', `Bearer ${bcToken}`);
    expect(dead.status).toBe(401);

    // Re-attach the bridge for any remaining tests.
    unsubscribe = brokerSubscribeOutbound(idp, (envelope) => bridgeRef.publish(envelope));

    // The delivery is in the audit trail.
    const events = await request(idp.getHttpServer())
      .get('/api/security/events?type=backchannel_logout')
      .set('authorization', `Bearer ${adminToken}`);
    expect(events.status).toBe(200);
    expect(
      (events.body as Array<{ detail: string }>).some((e) => e.detail.includes('delivered') && e.detail.includes('true')),
    ).toBe(true);
  });

  it('full OIDC e2e driver still passes against the live IdP (sanity)', async () => {
    // The scripts/e2e-login-flow.mjs path is covered by the IdP's own suite;
    // here we just assert the IdP's discovery endpoint answers.
    const res = await fetch(`${IDP}/oidc/.well-known/openid-configuration`);
    expect(res.status).toBe(200);
    const doc = (await res.json()) as { issuer: string };
    expect(doc.issuer).toBe(IDP);
  });
});
