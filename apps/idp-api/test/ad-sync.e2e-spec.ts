/**
 * Directory import + bulk grant e2e (docs/03).
 *
 * The IdP historically only learned about AD users at login (JIT). This suite
 * proves the new pre-provisioning flow: import the whole directory, curate
 * `adEnabled` from AD state, then grant claims to imported users who have
 * NEVER logged in — and have those claims appear in the token on their very
 * first login.
 *
 * LDAP is stubbed (AdIdentitySource.listUsers), everything else is real:
 * Prisma, the admin API, the interaction login flow and the token endpoint.
 */
import request from 'supertest';
import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { decodeJwt } from 'jose';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import 'reflect-metadata';
import type { Provider } from 'oidc-provider';
import { AppModule } from '../src/app.module.js';
import { withTestRedis, useTestPipes } from './support/idp-test-app.js';
import { ensureFixtureNamespaces } from './support/fixture-namespaces.js';
import { ensureFixtureCatalog } from './support/fixture-catalog.js';
import { ensureFixtureClients, SALES_CLIENT } from './support/fixture-clients.js';
import { OIDC_PROVIDER } from '#common/libs/oidc/oidc.module.js';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';
import { AdIdentitySource } from '#modules/identity/providers/ad-identity-source.provider.js';
import type { AdDirectoryUser } from '#modules/identity/contracts/identity-source.contract.js';

const REDIRECT = SALES_CLIENT.redirect;
const RESOURCE = SALES_CLIENT.resource;
const ADMIN_PASSWORD = process.env.IDP_ADMIN_PASSWORD ?? 'admin';

/**
 * Test accounts. The SIDs are synthetic but shaped like real ones, and the
 * username prefix keeps this suite's rows identifiable for cleanup.
 */
const ACCOUNTS = {
  alice: { sid: 'S-1-5-21-9999999999-8888888888-7777777777-2001', username: 'sync-alice' },
  bob: { sid: 'S-1-5-21-9999999999-8888888888-7777777777-2002', username: 'sync-bob' },
  carol: { sid: 'S-1-5-21-9999999999-8888888888-7777777777-2003', username: 'sync-carol' },
} as const;

function directoryEntry(
  key: keyof typeof ACCOUNTS,
  overrides: Partial<AdDirectoryUser> = {},
): AdDirectoryUser {
  const { sid, username } = ACCOUNTS[key];
  return {
    externalId: sid,
    username,
    email: `${username}@corp.local`,
    displayName: `Sync ${key}`,
    enabled: true,
    ...overrides,
  };
}

function pkcePair() {
  const verifier = 'ad-sync-e2e-verifier-0123456789abcdefghijklmnopqrstuvwxyz0123456789';
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

describe('Directory import + bulk grant (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaProvider;
  let adminToken: string;
  let listUsers: ReturnType<typeof vi.fn>;

  /** Full PKCE login through supertest (no absolute fetch — the suite may run beside a dev server). */
  async function login(username: string, password: string): Promise<{ status: number; accessToken?: string }> {
    const { verifier, challenge } = pkcePair();
    const agent = request.agent(app.getHttpServer());
    const auth = await agent.get(
      `/oidc/auth?client_id=${SALES_CLIENT.clientId}&response_type=code&scope=${encodeURIComponent('openid')}` +
        `&redirect_uri=${encodeURIComponent(REDIRECT)}&resource=${encodeURIComponent(RESOURCE)}` +
        `&code_challenge=${challenge}&code_challenge_method=S256&state=ad-sync&nonce=ad-sync-nonce`,
    );
    if (auth.status !== 303) return { status: auth.status };

    const interaction = new URL(auth.headers.location, 'http://localhost:3000');
    await agent.get(interaction.pathname + interaction.search);
    const submit = await agent
      .post(interaction.pathname + interaction.search)
      .send({ username, password });
    if (submit.status !== 303) return { status: submit.status };

    const resumeUrl = new URL(submit.headers.location!);
    const resume = await agent.get(resumeUrl.pathname + resumeUrl.search);
    if (resume.status !== 303) return { status: resume.status };

    const code = new URL(resume.headers.location, REDIRECT).searchParams.get('code');
    if (!code) return { status: 500 };

    const token = await request(app.getHttpServer())
      .post('/oidc/token')
      .set('authorization', `Basic ${Buffer.from(`${SALES_CLIENT.clientId}:${SALES_CLIENT.clientSecret}`).toString('base64')}`)
      .type('form')
      .send({
        grant_type: 'authorization_code',
        code,
        redirect_uri: REDIRECT,
        code_verifier: verifier,
        // docs/10 gotcha: without `resource` here the provider issues an
        // OPAQUE access token (no claims[]), even though the authorize leg
        // carried it.
        resource: RESOURCE,
      });
    if (token.status !== 200) return { status: token.status };
    const at = token.body.access_token as string;
    if (typeof at !== 'string') {
      throw new Error(`token response had no access_token: ${JSON.stringify(token.body).slice(0, 300)}`);
    }
    return { status: 200, accessToken: at };
  }

  const admin = (path: string) =>
    request(app.getHttpServer()).get(path).set('authorization', `Bearer ${adminToken}`);

  const ALL_SIDS = [...Object.values(ACCOUNTS).map((a) => a.sid), 'S-1-5-21-9999999999-8888888888-7777777777-2004'];

  /**
   * Remove this suite's rows. Order matters: Grant/Session/LocalCredential all
   * FK to User, and a successful login creates a Session row.
   *
   * Also restores `adEnabled` on AD users this suite does NOT own. A sync
   * treats every account missing from the directory it was given as vanished
   * and disables it — correct in production, but here the directory is a
   * three-entry mock, so a run sweeps every real AD user in the shared IdP database
   * (jdoe, live-DC leftovers). Without this, later suites that log in as jdoe
   * fail with "account disabled" purely because of collection order.
   */
  async function cleanupSuiteRows(): Promise<void> {
    const users = await prisma.user.findMany({
      where: { OR: [{ externalId: { in: ALL_SIDS } }, { username: { startsWith: 'sync-' } }] },
      select: { id: true },
    });
    const ids = users.map((u) => u.id);
    if (ids.length > 0) {
      await prisma.session.deleteMany({ where: { userId: { in: ids } } });
      await prisma.grant.deleteMany({ where: { userId: { in: ids } } });
      await prisma.localCredential.deleteMany({ where: { userId: { in: ids } } });
      await prisma.user.deleteMany({ where: { id: { in: ids } } });
    }
    // Un-sweep the rows the mocked directory never saw.
    await prisma.user.updateMany({
      where: { source: 'ad', id: { notIn: ids } },
      data: { adEnabled: true },
    });
    await prisma.adSyncRun.deleteMany();
    await prisma.securityEvent.deleteMany({ where: { type: { startsWith: 'ad_sync' } } });
  }

  beforeAll(async () => {
    listUsers = vi.fn();

    // Stub the DC: listUsers() is the unit under test's input, authenticate()
    // stands in for a real AD bind for these synthetic accounts (and keeps the
    // shared dev-fixture jdoe working for the other suites).
    const fixture = new AdIdentitySource({ getOrThrow: () => ({ devMode: true }) } as never);
    const moduleFixture = await withTestRedis(Test.createTestingModule({ imports: [AppModule] }))
      .overrideProvider(AdIdentitySource)
      .useValue({
        source: 'ad',
        authenticate: async (u: string, p: string) => {
          if (p !== 'domain-password-123') return null;
          const account = Object.values(ACCOUNTS).find((a) => a.username === u);
          if (account) {
            return {
              externalId: account.sid,
              username: account.username,
              email: `${account.username}@corp.local`,
              displayName: `Sync ${account.username}`,
              groups: [],
            };
          }
          return fixture.authenticate(u, p);
        },
        listUsers: (...args: unknown[]) => listUsers(...args),
      })
      .compile();

    app = moduleFixture.createNestApplication();
    useTestPipes(app);
    // same /oidc bridge as main.ts and createIdpTestApp()
    const provider = app.get<Provider>(OIDC_PROVIDER);
    const httpAdapter = app.getHttpAdapter();
    const providerHandler = provider.callback();
    httpAdapter.use('/oidc', (req: any, res: any) => {
      req.url = req.url.replace(/^\/oidc/, '') || '/';
      providerHandler(req, res);
    });
    app.setGlobalPrefix('api', {
      exclude: [
        'interaction/:uid',
        'interaction/:uid/password',
        'branding/logo.png',
        'branding/Vazirmatn-Regular.woff2',
        'branding/Vazirmatn-Bold.woff2',
        'branding/login-page.js',
      ],
    });
    await app.init();

    prisma = app.get(PrismaProvider);

    // The seed no longer writes catalog rows or test clients (services
    // declare their own catalogs over the broker) — the suites must ensure
    // the keys and fixture clients exist before any grant/mint touches them.
    await ensureFixtureCatalog(prisma);
    await ensureFixtureClients(prisma);

    const tokenRes = await request(app.getHttpServer())
      .post('/api/auth/admin-token')
      .send({ username: 'admin', password: ADMIN_PASSWORD });
    adminToken = tokenRes.body.token as string;

    // Idempotency: drop anything a previous run left behind.
    await cleanupSuiteRows();
  }, 60_000);

  afterAll(async () => {
    await cleanupSuiteRows();
    await app.close();
  });

  it('guards every sync endpoint behind the admin token', async () => {
    const srv = app.getHttpServer();
    await request(srv).post('/api/ad/sync').expect(401);
    await request(srv).get('/api/ad/sync/status').expect(401);
    await request(srv).get('/api/ad/directory').expect(401);
  });

  it('imports the directory — users exist before their first login', async () => {
    listUsers.mockResolvedValue([directoryEntry('alice'), directoryEntry('bob'), directoryEntry('carol')]);

    const res = await request(app.getHttpServer())
      .post('/api/ad/sync')
      .set('authorization', `Bearer ${adminToken}`)
      .expect(201);
    expect(res.body.created).toBe(3);
    expect(res.body.totalInDirectory).toBe(3);
    // `disabled` counts every AD row the (fake, 3-entry) directory did not
    // return — real AD users left in the shared IdP database by a live-DC run are
    // legitimately swept. The per-user assertions below are the real check.

    const imported = await prisma.user.findMany({ where: { username: { startsWith: 'sync-' } } });
    expect(imported).toHaveLength(3);
    for (const u of imported) {
      expect(u.source).toBe('ad');
      expect(u.externalId).toMatch(/^S-1-5-21-/);
      expect(u.adEnabled).toBe(true);
      expect(u.adSyncedAt).toBeInstanceOf(Date);
    }

    // the admin list can now filter to AD-only users (docs/03 pre-provisioning)
    const list = await admin('/api/Users?source=ad&search=sync-').expect(200);
    expect(list.body.totalCount).toBe(3);

    // and the run is on record for the console
    const status = await admin('/api/ad/sync/status').expect(200);
    expect(status.body.adUsers).toBeGreaterThanOrEqual(3);
    expect(status.body.runs[0].status).toBe('success');
  });

  it('is idempotent and refreshes changed profile fields', async () => {
    listUsers.mockResolvedValue([
      directoryEntry('alice', { displayName: 'Alice Renamed', email: 'alice.new@corp.local' }),
      directoryEntry('bob'),
      directoryEntry('carol'),
    ]);

    const res = await request(app.getHttpServer())
      .post('/api/ad/sync')
      .set('authorization', `Bearer ${adminToken}`)
      .expect(201);
    expect(res.body.created).toBe(0);
    expect(res.body.updated).toBe(1);

    const alice = await prisma.user.findUnique({ where: { source_externalId: { source: 'ad', externalId: ACCOUNTS.alice.sid } } });
    expect(alice!.displayName).toBe('Alice Renamed');
    expect(alice!.email).toBe('alice.new@corp.local');
  });

  it('re-keys a user whose AD account was recreated under a new SID', async () => {
    // Rebuilding a dev DC (`down -v`) provisions a fresh domain, so every
    // account keeps its name but gets a new objectSid. Without re-keying, the
    // sync would see a permanent username collision and skip forever.
    const alice = await prisma.user.findUniqueOrThrow({
      where: { source_externalId: { source: 'ad', externalId: ACCOUNTS.alice.sid } },
    });
    // Namespace grant gate (docs/06): 'sales.deals.list' is in the sales
    // namespace — alice must hold it for the grant to be accepted.
    await ensureFixtureNamespaces(prisma, ACCOUNTS.alice.username, ['sales']);
    // a curated grant that must survive the re-key
    await request(app.getHttpServer())
      .post(`/api/users/${alice.id}/claims`)
      .set('authorization', `Bearer ${adminToken}`)
      .send({ claimKey: 'sales.deals.list' })
      .expect(204);
    const NEW_SID = 'S-1-5-21-1111111111-2222222222-3333333333-7001';

    listUsers.mockResolvedValue([
      { externalId: NEW_SID, username: ACCOUNTS.alice.username, displayName: 'Alice After Rebuild', enabled: true },
      directoryEntry('bob'),
      directoryEntry('carol'),
    ]);

    const res = await request(app.getHttpServer())
      .post('/api/ad/sync')
      .set('authorization', `Bearer ${adminToken}`)
      .expect(201);
    expect(res.body.rebound).toBe(1);
    expect(res.body.skipped).toBe(0);

    const after = await prisma.user.findUniqueOrThrow({ where: { id: alice.id } });
    expect(after.externalId).toBe(NEW_SID);
    expect(after.displayName).toBe('Alice After Rebuild');

    // the row — and therefore its grants — survived the re-key
    const grants = await prisma.grant.findMany({ where: { userId: alice.id } });
    expect(grants.length).toBeGreaterThan(0);

    // no duplicate row was created for the same username
    const named = await prisma.user.findMany({ where: { username: ACCOUNTS.alice.username } });
    expect(named).toHaveLength(1);

    // restore the original SID for the remaining tests
    await prisma.user.update({
      where: { id: alice.id },
      data: { externalId: ACCOUNTS.alice.sid, displayName: 'Sync alice' },
    });
  });

  it('flags a vanished AD account as adEnabled=false and keeps its grants', async () => {
    // carol disappears from the directory; alice gets a grant first so we can
    // prove the row (and its authorisation state) survives the sweep.
    const alice = await prisma.user.findUniqueOrThrow({ where: { source_externalId: { source: 'ad', externalId: ACCOUNTS.alice.sid } } });
    // Namespace grant gate: 'sales.deals.list' is in the sales namespace.
    await ensureFixtureNamespaces(prisma, ACCOUNTS.alice.username, ['sales']);
    await request(app.getHttpServer())
      .post(`/api/users/${alice.id}/claims`)
      .set('authorization', `Bearer ${adminToken}`)
      .send({ claimKey: 'sales.deals.list' })
      .expect(204);

    listUsers.mockResolvedValue([directoryEntry('alice'), directoryEntry('bob')]);
    const res = await request(app.getHttpServer())
      .post('/api/ad/sync')
      .set('authorization', `Bearer ${adminToken}`)
      .expect(201);
    expect(res.body.disabled).toBe(1);

    const carol = await prisma.user.findUnique({ where: { source_externalId: { source: 'ad', externalId: ACCOUNTS.carol.sid } } });
    expect(carol).not.toBeNull();
    expect(carol!.adEnabled).toBe(false);
    expect(carol!.status).toBe('active'); // admin intent untouched

    const aliceGrants = await prisma.grant.findMany({ where: { userId: alice.id } });
    expect(aliceGrants.map((g) => g.claimKey)).toContain('sales.deals.list');
  });

  it('never overrides an admin-disable and reports username collisions', async () => {
    // admin disables bob in the IdP; AD still says he is enabled
    const bob = await prisma.user.findUniqueOrThrow({ where: { source_externalId: { source: 'ad', externalId: ACCOUNTS.bob.sid } } });
    await request(app.getHttpServer())
      .patch(`/api/Users/${bob.id}`)
      .set('authorization', `Bearer ${adminToken}`)
      .send({ status: 'disabled' })
      .expect(200);

    // a fourth AD account whose username is already taken by a local user
    await prisma.user.create({
      data: { source: 'local', username: 'sync-collision', displayName: 'Local Owner' },
    });
    listUsers.mockResolvedValue([
      directoryEntry('alice'),
      directoryEntry('bob'),
      { externalId: 'S-1-5-21-9999999999-8888888888-7777777777-2004', username: 'sync-collision', enabled: true },
    ]);

    const res = await request(app.getHttpServer())
      .post('/api/ad/sync')
      .set('authorization', `Bearer ${adminToken}`)
      .expect(201);
    expect(res.body.skipped).toBe(1);
    expect(res.body.skippedReasons[0].username).toBe('sync-collision');

    const bobAfter = await prisma.user.findUniqueOrThrow({ where: { id: bob.id } });
    expect(bobAfter.status).toBe('disabled'); // the admin's decision stands
    expect(bobAfter.adEnabled).toBe(true); // the directory still has him

    // no duplicate row was created for the colliding username
    const collisions = await prisma.user.findMany({ where: { username: 'sync-collision' } });
    expect(collisions).toHaveLength(1);
    expect(collisions[0].source).toBe('local');

    // re-enable bob for the remaining tests
    await prisma.user.update({ where: { id: bob.id }, data: { status: 'active' } });
    await prisma.user.deleteMany({ where: { username: 'sync-collision' } });
  });

  it('bulk-grants a claim to imported users and it lands in their FIRST token', async () => {
    // carol's account is back, so restore her before the grant
    listUsers.mockResolvedValue([directoryEntry('alice'), directoryEntry('bob'), directoryEntry('carol')]);
    await request(app.getHttpServer())
      .post('/api/ad/sync')
      .set('authorization', `Bearer ${adminToken}`)
      .expect(201);

    const imported = await prisma.user.findMany({ where: { username: { startsWith: 'sync-' } } });
    const ids = imported.map((u) => u.id);
    expect(ids).toHaveLength(3);

    // Namespace grant gate (docs/06): the imported users must hold 'sales'
    // before the bulk grant — otherwise every id is skipped.
    for (const acct of Object.values(ACCOUNTS)) {
      await ensureFixtureNamespaces(prisma, acct.username, ['sales']);
    }
    const bulk = await request(app.getHttpServer())
      .post('/api/users/bulk-claims')
      .set('authorization', `Bearer ${adminToken}`)
      .send({ userIds: ids, claimKey: 'sales', reason: 'ad-sync e2e' })
      .expect(200);
    expect(bulk.body.granted).toBe(3);
    expect(bulk.body.skipped).toHaveLength(0);

    // First-ever login for bob: the pre-assigned grant must be in the token.
    const login1 = await login(ACCOUNTS.bob.username, 'domain-password-123');
    expect(login1.status).toBe(200);
    const claims = decodeJwt(login1.accessToken!).claims as string[];
    expect(claims).toContain('sales');
  });

  it('rejects a bulk grant with a claim key outside the catalog', async () => {
    const alice = await prisma.user.findUniqueOrThrow({ where: { source_externalId: { source: 'ad', externalId: ACCOUNTS.alice.sid } } });
    const res = await request(app.getHttpServer())
      .post('/api/users/bulk-claims')
      .set('authorization', `Bearer ${adminToken}`)
      .send({ userIds: [alice.id], claimKey: 'ghost.claim.key' })
      .expect(400);
    expect(String(res.body.message)).toContain('not in the catalog');
  });

  it('previews the directory without writing anything', async () => {
    listUsers.mockResolvedValue([directoryEntry('alice')]);
    const before = await prisma.user.count({ where: { source: 'ad' } });
    const res = await admin('/api/ad/directory').expect(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].username).toBe('sync-alice');
    expect(await prisma.user.count({ where: { source: 'ad' } })).toBe(before);
  });
});
