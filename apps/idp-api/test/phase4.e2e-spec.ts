/**
 * Phase 4 e2e (docs/09): sessions/revocation hardening —
 *   1. AD group → claim mapping rules (grant at login, sync at re-login)
 *   2. session revoke sweeps refresh tokens (failed refresh, docs/05)
 *   3. security audit trail records the whole story
 *   4. session views: enriched list + who's-online grouping
 *   5. login rate limiting + lockout (LAST — it locks the admin login)
 *
 * Back-channel logout delivery is covered by the IdP-side suites; this file
 * covers the IdP session/security surface.
 */
import request from 'supertest';
import { INestApplication } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { hashPassword } from '#common/utils/password.js';
import { decodeJwt } from 'jose';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import 'reflect-metadata';
import { createIdpTestApp } from './support/idp-test-app.js';
import { ensureFixtureNamespaces } from './support/fixture-namespaces.js';
import { ensureFixtureCatalog } from './support/fixture-catalog.js';
import { ensureFixtureClients, SALES_CLIENT, HR_CLIENT } from './support/fixture-clients.js';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';

// Only a base for resolving the provider's relative Location headers —
// requests themselves go through supertest against the in-process app.
const IDP = 'http://localhost:3000';
const REDIRECT = SALES_CLIENT.redirect;
const RESOURCE = SALES_CLIENT.resource;

// The env-defined IdP admin (IDP_ADMIN_PASSWORD). The admin has no DB row —
// /api/auth/admin-token validates env credentials directly — so tests that
// need an OIDC LOGIN subject use a dedicated local user created below.
const ADMIN_PASSWORD = process.env.IDP_ADMIN_PASSWORD ?? 'admin';
const LOGIN_USER = 'phase4-local';
const LOGIN_PASS = 'phase4-pass-123';

/** Deterministic PKCE pair so the code exchange actually succeeds. */
function pkcePair(): { verifier: string; challenge: string } {
  const verifier = 'phase4-e2e-verifier-0123456789abcdefghijklmnopqrstuvwxyz0123456789';
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

describe('IdP Phase 4 (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaProvider;
  let adminToken: string;
  let loginUserId: string;
  let jdoeId: string;

  /** Full interaction login with a real PKCE pair; returns the token set. */
  async function interactionLogin(
    username: string,
    password: string,
    opts: { offline?: boolean; userAgent?: string } = {},
  ): Promise<{ status: number; tokens?: { access_token: string; refresh_token?: string }; location?: string }> {
    const { challenge } = pkcePair();
    const scope = opts.offline ? 'openid offline_access' : 'openid';
    // prompt=consent is what unlocks offline_access (the SDK auto-adds it).
    const prompt = opts.offline ? '&prompt=consent' : '';
    const agent = request.agent(app.getHttpServer());
    const auth = await agent.get(
      `/oidc/auth?client_id=${SALES_CLIENT.clientId}&response_type=code&scope=${encodeURIComponent(scope)}` +
        `${prompt}&redirect_uri=${encodeURIComponent(REDIRECT)}&resource=${encodeURIComponent(RESOURCE)}` +
        `&code_challenge=${challenge}&code_challenge_method=S256` +
        `&state=phase4&nonce=phase4-nonce`,
    );
    if (auth.status !== 303) return { status: auth.status };
    const interactionUrl = new URL(auth.headers.location, IDP);
    await agent.get(interactionUrl.pathname + interactionUrl.search).set('user-agent', opts.userAgent ?? 'vitest');
    const submit = await agent
      .post(interactionUrl.pathname + interactionUrl.search)
      .set('user-agent', opts.userAgent ?? 'vitest')
      .send({ username, password });
    if (submit.status !== 303) {
      return { status: submit.status };
    }
    // Resume happens at the provider's ephemeral path from the submit's
    // Location (/oidc/auth/<uid>) — NOT the interaction page again.
    const resumeUrl = new URL(submit.headers.location!);
    const resume = await agent.get(resumeUrl.pathname + resumeUrl.search);
    if (resume.status !== 303) {
      console.log('LOGIN DEBUG resume:', username, resume.status, String(resume.text || '').slice(0, 200).replace(/\s+/g, ' '));
      return { status: resume.status };
    }
    const callback = new URL(resume.headers.location, REDIRECT);
    const code = callback.searchParams.get('code');
    if (!code) return { status: 500 };

    const basic = Buffer.from(`${SALES_CLIENT.clientId}:${SALES_CLIENT.clientSecret}`).toString('base64');
    // Through supertest against THIS app — never fetch(`http://localhost:3000`):
    // the code was issued by the in-process provider, so a live dev server on
    // :3000 would see an unknown grant and answer invalid_grant (docs/10 "the
    // suite also needs its own port" trap).
    const token = await request(app.getHttpServer())
      .post('/oidc/token')
      .set('authorization', `Basic ${basic}`)
      .type('form')
      .send({
        grant_type: 'authorization_code',
        code,
        redirect_uri: REDIRECT,
        code_verifier: pkcePair().verifier,
        resource: RESOURCE,
      });
    if (token.status !== 200) {
      console.log('LOGIN DEBUG token:', token.status, String(token.text ?? '').slice(0, 160));
      return { status: token.status };
    }
    const dbg = token.body as Record<string, unknown>;
    if (opts.offline && !dbg.refresh_token) {
      console.log('LOGIN DEBUG no-refresh:', Object.keys(dbg), JSON.stringify(dbg).slice(0, 200));
      return { status: 200, tokens: dbg as { access_token: string } };
    }
    return { status: 200, tokens: dbg as { access_token: string; refresh_token?: string } };
  }

  beforeAll(async () => {
    app = await createIdpTestApp();
    await app.init();
    // No app.listen(): every request goes through supertest's own ephemeral
    // listener, so the suite never collides with a dev server on :3000.

    prisma = app.get(PrismaProvider);

    // The seed no longer writes catalog rows or test clients (services
    // declare their own catalogs over the broker) — the suites must ensure
    // the keys and fixture clients exist before any grant/mint touches them.
    await ensureFixtureCatalog(prisma);
    await ensureFixtureClients(prisma);

    // The env admin has no User row (env-only identity) — tests reference
    // sessions by the local login user instead.
    // Dedicated local login subject: the throttle/lockout suite locks it,
    // which must never bleed into other suites' users.
    await prisma.user.upsert({
      where: { username: LOGIN_USER },
      update: {},
      create: {
        source: 'local',
        username: LOGIN_USER,
        displayName: 'Phase 4 Local',
        status: 'active',
        localCredential: { create: { passwordHash: await hashPassword(LOGIN_PASS) } },
      },
    });
    // Namespace login gate (docs/06): this suite logs in against the sales
    // fixture client (and jdoe's membership is ensured explicitly below).
    await ensureFixtureNamespaces(prisma, LOGIN_USER, [SALES_CLIENT.namespace, HR_CLIENT.namespace]);
    loginUserId = (await prisma.user.findUniqueOrThrow({ where: { username: LOGIN_USER } })).id;

    // jdoe is the dev AD fixture user — make sure the row exists and holds
    // the sales namespace (the login gate) before the boot login below.
    await prisma.user.upsert({
      where: { username: 'jdoe' },
      update: { status: 'active', adEnabled: true },
      create: {
        source: 'ad',
        externalId: 'S-1-5-21-3623811015-3361044348-30300820-1013',
        username: 'jdoe',
        email: 'jdoe@corp.local',
        displayName: 'Jane Doe (dev AD)',
        status: 'active',
        adEnabled: true,
      },
    });
    await ensureFixtureNamespaces(prisma, 'jdoe', [SALES_CLIENT.namespace]);

    // jdoe is the dev AD fixture user — created on first AD login, so
    // trigger it here (also proves the resolver path works before tests).
    const boot = await interactionLogin('jdoe', 'domain-password-123');
    expect(boot.status).toBe(200);
    const jdoe = await prisma.user.findUnique({ where: { username: 'jdoe' } });
    jdoeId = jdoe!.id;

    const res = await request(app.getHttpServer())
      .post('/api/auth/admin-token')
      .send({ username: 'admin', password: ADMIN_PASSWORD });
    adminToken = res.body.token as string;

    // Idempotency: clean groups, jdoe's group-rule grants, audit trail — and
    // the PERSISTENT credential lockouts earlier runs (incl. this suite's
    // own wrong-password test) left behind.
    await prisma.adGroup.deleteMany();
    await prisma.userAdGroup.deleteMany({ where: { userId: jdoeId } });
    await prisma.grant.deleteMany({
      where: { userId: jdoeId, grantedBy: 'group-rule' },
    });
    await prisma.userNamespace.deleteMany({
      where: { userId: jdoeId, assignedBy: 'group-rule' },
    });
    await prisma.userRole.deleteMany({ where: { userId: jdoeId, assignedBy: 'group-rule' } });
    await prisma.securityEvent.deleteMany();
    await prisma.localCredential.updateMany({
      data: { failedAttempts: 0, lockedUntil: null },
    });
  }, 60_000);

  afterAll(async () => {
    await app.close();
  });

  // ── 1) AD group → namespaces/roles/claims ──────────────────

  it('group rule: AD login resolves the group claim source without copying it to Grant', async () => {
    // 'Domain Users' is the dev fixture group for jdoe.
    const create = await request(app.getHttpServer())
      .post('/api/ad-groups')
      .set('authorization', `Bearer ${adminToken}`)
      .send({ groupName: 'Domain Users' });
    expect(create.status).toBe(201);
    const groupId = create.body.id as string;

    const updated = await request(app.getHttpServer())
      .patch(`/api/ad-groups/${groupId}`)
      .set('authorization', `Bearer ${adminToken}`)
      .send({ namespaces: [SALES_CLIENT.namespace] });
    expect(updated.status).toBe(200);
    await request(app.getHttpServer())
      .put(`/api/ad-groups/${groupId}/claims`)
      .set('authorization', `Bearer ${adminToken}`)
      .send({ claimKeys: ['sales.deals.list'] })
      .expect(200);

    const login = await interactionLogin('jdoe', 'domain-password-123');
    expect(login.status).toBe(200);
    expect(login.tokens?.access_token).toBeTruthy();

    expect(await prisma.grant.count({ where: { userId: jdoeId, grantedBy: 'group-rule' } })).toBe(0);

    // observed membership is recorded for the console's discovered/members views
    const membership = await prisma.userAdGroup.findFirst({ where: { userId: jdoeId, groupKey: 'domain users' } });
    expect(membership).toBeTruthy();

    // Second login does not duplicate.
    await interactionLogin('jdoe', 'domain-password-123');

    const count = await prisma.grant.count({
      where: { userId: jdoeId, claimKey: 'sales.deals.list' },
    });
    expect(count).toBe(0);
  });

  it('group-rule validation failures are 400s with messages, unknown id deletes are 404s', async () => {
    // Regression for the bare-500 era (2026-11-30 sweep): typos in the
    // admin UI must surface as 400 + message, not Internal server error.
    const groups = await request(app.getHttpServer())
      .get('/api/ad-groups?pageSize=100')
      .set('authorization', `Bearer ${adminToken}`);
    const groupId = (groups.body.items as Array<{ id: string; groupName: string }>).find(
      (g) => g.groupName === 'Domain Users',
    )!.id;

    const badKey = await request(app.getHttpServer())
      .put(`/api/ad-groups/${groupId}/claims`)
      .set('authorization', `Bearer ${adminToken}`)
      .send({ claimKeys: ['BAD KEY'] });
    expect(badKey.status).toBe(400);
    expect(String(badKey.body.message)).toContain('invalid claim key');

    const badName = await request(app.getHttpServer())
      .post('/api/ad-groups')
      .set('authorization', `Bearer ${adminToken}`)
      .send({ groupName: '   ' });
    expect(badName.status).toBe(400);
    expect(String(badName.body.message)).toContain('groupName is required');

    const badNamespace = await request(app.getHttpServer())
      .patch(`/api/ad-groups/${groupId}`)
      .set('authorization', `Bearer ${adminToken}`)
      .send({ namespaces: ['no-such-namespace'] });
    expect(badNamespace.status).toBe(400);

    const deadDelete = await request(app.getHttpServer())
      .delete('/api/ad-groups/00000000-0000-0000-0000-000000000000')
      .set('authorization', `Bearer ${adminToken}`);
    expect(deadDelete.status).toBe(404);
  });

  it('group disable: the stale group-rule grant and namespace are dropped at the next login', async () => {
    const groups = await request(app.getHttpServer())
      .get('/api/ad-groups?pageSize=100')
      .set('authorization', `Bearer ${adminToken}`);
    const groupId = (groups.body.items as Array<{ id: string; groupName: string }>).find(
      (g) => g.groupName === 'Domain Users',
    )!.id;

    await request(app.getHttpServer())
      .patch(`/api/ad-groups/${groupId}`)
      .set('authorization', `Bearer ${adminToken}`)
      .send({ status: 'disabled' })
      .expect(200);

    // jdoe still logs in — disable turns rules off, never blocks login.
    // (The namespace gate for the sales client would now fail if the login
    // tries it; the fixture had sales as an admin namespace too, so the
    // login succeeds and the group-derived rows are reconciled.)
    const login = await interactionLogin('jdoe', 'domain-password-123');
    expect(login.status).toBe(200);

    const count = await prisma.grant.count({
      where: { userId: jdoeId, claimKey: 'sales.deals.list' },
    });
    expect(count).toBe(0); // auto-grant gone; admin/manual grants untouched
  });

  // ── 2) Revoke sweeps refresh tokens (docs/05 failed refresh) ──

  it('session revoke: grant sweep means the refresh token dies with it', async () => {
    const login = await interactionLogin(LOGIN_USER, LOGIN_PASS, { offline: true });
    expect(login.status).toBe(200);
    expect(login.tokens?.refresh_token).toBeTruthy();
    const refreshToken = login.tokens!.refresh_token!;

    const basic = Buffer.from(`${SALES_CLIENT.clientId}:${SALES_CLIENT.clientSecret}`).toString('base64');
    const refresh = (rt: string) =>
      request(app.getHttpServer())
        .post('/oidc/token')
        .set('authorization', `Basic ${basic}`)
        .type('form')
        .send({ grant_type: 'refresh_token', refresh_token: rt, resource: RESOURCE });

    // Sanity: refresh works while the session lives (rotation).
    const ok = await refresh(refreshToken);
    expect(ok.status).toBe(200);
    const rotated = ok.body as { refresh_token: string };

    // Revoke the session via the admin API.
    const sessions = await request(app.getHttpServer())
      .get('/api/sessions')
      .set('authorization', `Bearer ${adminToken}`);
    const mine = (sessions.body as Array<{ id: string; userId: string }>).find(
      (s) => s.userId === loginUserId && s.status === 'active',
    );
    expect(mine).toBeTruthy();
    await request(app.getHttpServer())
      .post(`/api/sessions/${mine!.id}/revoke`)
      .set('authorization', `Bearer ${adminToken}`)
      .expect(204);

    // The rotated refresh token is dead: the grant sweep removed it
    // (invalid_grant — refresh fails after revoke, docs/05).
    const dead = await refresh(rotated.refresh_token);
    expect(dead.status).toBe(400);
  });

  // ── 2b) Refresh-token replay detection (docs/08) ──────────

  it('replaying a rotated refresh token revokes the family and is audited + alerted', async () => {
    const login = await interactionLogin(LOGIN_USER, LOGIN_PASS, { offline: true });
    expect(login.status).toBe(200);
    const original = login.tokens!.refresh_token!;

    const basic = Buffer.from(`${SALES_CLIENT.clientId}:${SALES_CLIENT.clientSecret}`).toString('base64');
    const refresh = (rt: string) =>
      request(app.getHttpServer())
        .post('/oidc/token')
        .set('authorization', `Basic ${basic}`)
        .type('form')
        .send({ grant_type: 'refresh_token', refresh_token: rt, resource: RESOURCE });

    // 1) Use it once — rotation hands back a replacement.
    const first = await refresh(original);
    expect(first.status).toBe(200);
    const rotated = (first.body as { refresh_token: string }).refresh_token;

    // 2) Replay the ORIGINAL: provider detects reuse → family revoked.
    const replay = await refresh(original);
    expect(replay.status).toBe(400);

    // 3) Even the ROTATED token is dead now (family revocation).
    const deadToo = await refresh(rotated);
    expect(deadToo.status).toBe(400);

    // 4) The story is in the audit trail (docs/08: reuse raises an event).
    const events = await request(app.getHttpServer())
      .get('/api/security/events?type=token_family_revoked')
      .set('authorization', `Bearer ${adminToken}`);
    expect(events.status).toBe(200);
    expect(
      (events.body as Array<{ type: string }>).some((e) => e.type === 'token_family_revoked'),
    ).toBe(true);
  });

  // ── 3) Audit trail: the whole story ────────────────────────

  it('security events recorded: login_failed, session_revoked, group_rules_applied', async () => {
    // Some failure noise for the audit (not enough to lock).
    await interactionLogin(LOGIN_USER, 'definitely-wrong');

    const events = await request(app.getHttpServer())
      .get('/api/security/events')
      .set('authorization', `Bearer ${adminToken}`);
    expect(events.status).toBe(200);
    const types = (events.body as Array<{ type: string }>).map((e) => e.type);
    expect(types).toContain('login_failed');
    expect(types).toContain('session_revoked');
    expect(types).toContain('group_rules_applied');

    // Filtering works.
    const revoked = await request(app.getHttpServer())
      .get('/api/security/events?type=session_revoked')
      .set('authorization', `Bearer ${adminToken}`);
    expect(revoked.status).toBe(200);
    for (const e of revoked.body as Array<{ type: string }>) {
      expect(e.type).toBe('session_revoked');
    }
  });

  // ── 4) Session views: enriched + who's online ──────────────

  it('session list is enriched (user + device) and /online groups by user', async () => {
    const login = await interactionLogin(LOGIN_USER, LOGIN_PASS, {
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    });
    expect(login.status).toBe(200);

    const list = await request(app.getHttpServer())
      .get('/api/sessions')
      .set('authorization', `Bearer ${adminToken}`);
    expect(list.status).toBe(200);
    const enriched = (list.body as Array<{
      user: { username: string } | null;
      device: { browser: string; os: string } | null;
    }>).find((s) => s.user?.username === LOGIN_USER);
    expect(enriched).toBeTruthy();
    expect(enriched!.device).toEqual({ browser: 'Chrome', os: 'macOS' });

    const online = await request(app.getHttpServer())
      .get('/api/sessions/online')
      .set('authorization', `Bearer ${adminToken}`);
    expect(online.status).toBe(200);
    const adminRow = (online.body as Array<{
      username: string | null;
      sessionCount: number;
    }>).find((r) => r.username === LOGIN_USER);
    expect(adminRow?.sessionCount).toBeGreaterThan(0);
  });

  // ── 4b) Second fixture client (HR) — docs/09 DoD ──────────

  it('the HR fixture client completes the same code flow and receives hr-namespaced claims', async () => {
    const { challenge } = pkcePair();
    const agent = request.agent(app.getHttpServer());
    const auth = await agent.get(
      `/oidc/auth?client_id=${HR_CLIENT.clientId}&response_type=code&scope=openid` +
        `&redirect_uri=${encodeURIComponent(HR_CLIENT.callback)}` +
        `&resource=${encodeURIComponent(HR_CLIENT.resource)}` +
        `&code_challenge=${challenge}&code_challenge_method=S256`,
    );
    expect(auth.status).toBe(303);
    const interactionUrl = new URL(auth.headers.location, IDP);
    await agent.get(interactionUrl.pathname + interactionUrl.search);
    const submit = await agent
      .post(interactionUrl.pathname + interactionUrl.search)
      .send({ username: LOGIN_USER, password: LOGIN_PASS });
    expect(submit.status).toBe(303);
    const resumeUrl = new URL(submit.headers.location, IDP);
    const resume = await agent.get(resumeUrl.pathname + resumeUrl.search);
    expect(resume.status).toBe(303);
    const callback = new URL(resume.headers.location, 'http://localhost:4100');
    const code = callback.searchParams.get('code');
    expect(code).toBeTruthy();

    const basic = Buffer.from(`${HR_CLIENT.clientId}:${HR_CLIENT.clientSecret}`).toString('base64');
    const token = await request(app.getHttpServer())
      .post('/oidc/token')
      .set('authorization', `Basic ${basic}`)
      .type('form')
      .send({
        grant_type: 'authorization_code',
        code: code!,
        redirect_uri: HR_CLIENT.callback,
        code_verifier: pkcePair().verifier,
        resource: HR_CLIENT.resource,
      });
    expect(token.status).toBe(200);
    const tokens = token.body as { access_token?: string };
    expect(tokens.access_token, JSON.stringify(Object.keys(tokens)).slice(0, 200)).toBeTruthy();
    // Audience is the hr resource; sales grants must NOT leak in.
    if (!tokens.access_token!.includes('.')) {
      throw new Error(`AT not a JWT: '${tokens.access_token!.slice(0, 40)}' keys=${Object.keys(tokens).join(',')}`);
    }
    const payload = decodeJwt(tokens.access_token!) as { aud: string; claims?: string[]; preferred_username?: string };
    expect(payload.aud).toBe(HR_CLIENT.resource);
    expect((payload.claims ?? []).every((c) => c.startsWith('hr.'))).toBe(true);
    // The human-readable login name rides in the AT itself (docs/04 §payload).
    expect(payload.preferred_username).toBe(LOGIN_USER);
  });

  // ── 5) Login rate limiting (LAST — locks the admin login) ──

  it('lockout: 5 wrong passwords lock username+source; correct password rejected too', async () => {
    // 5 failures → 200 with the error page until the lock trips.
    for (let i = 0; i < 5; i++) {
      const status = await interactionLogin(LOGIN_USER, 'wrong-password').then((r) => r.status);
      expect([200, 401, 423]).toContain(status); // lock may trip on the 5th
    }

    // Locked: even the CORRECT password is rejected (423 Locked).
    const locked = await interactionLogin(LOGIN_USER, LOGIN_PASS);
    expect(locked.status).toBe(423);

    // A different username from the same ip is unaffected.
    const other = await interactionLogin('jdoe', 'domain-password-123');
    expect(other.status).toBe(200);

    // The lockout is in the audit trail.
    const events = await request(app.getHttpServer())
      .get('/api/security/events?type=login_locked')
      .set('authorization', `Bearer ${adminToken}`);
    expect(events.status).toBe(200);
    const lockedEvents = events.body as Array<{ type: string; username?: string; detail: string }>;
    expect(
      lockedEvents.some((e) => e.type === 'login_locked' && e.username === LOGIN_USER),
    ).toBe(true);
  });
});
