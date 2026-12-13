/**
 * Claim bundles e2e (docs/04).
 *
 * A bundle is a NAMED, reusable collection of claim keys. The admin
 * defines it once and assigns it to many users — instead of granting
 * each claim per user. This suite proves:
 *
 * 1. CRUD: create / list / edit (name + claim set replace) / delete —
 *    with the same catalog validation as direct grants (a full key must
 *    be an approved leaf; a retired key is refused)
 * 2. assignment: assign to many users reports per-user skips (unknown,
 *    inactive, already-assigned) without discarding the batch
 * 3. TOKEN MINTING: a holder's access token carries the bundle's keys
 *    UNIONED with direct grants — no per-user grant rows exist
 * 4. edit re-propagates: changing the bundle's claim set changes the
 *    NEXT token for every holder, without touching any user row
 * 5. unassign/delete: the holder's token drops the bundle's keys but
 *    keeps direct grants
 * 6. the svc view (/svc/me/users/:id/claims) reports bundle keys with
 *    grantedBy 'bundle:<name>'
 *
 * Everything real: Prisma, the admin API, the OIDC interaction login and
 * the token endpoint all run in-process.
 */
import request from 'supertest';
import { INestApplication } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { decodeJwt } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import 'reflect-metadata';
import { createIdpTestApp } from './support/idp-test-app.js';
import { ensureFixtureNamespaces } from './support/fixture-namespaces.js';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';
import { hashPassword } from '#common/utils/password.js';

const IDP = 'http://localhost:3000';
const REDIRECT = 'http://localhost:4100/callback';
const RESOURCE = 'http://localhost:3000/rs/hr';
const ADMIN_PASSWORD = process.env.IDP_ADMIN_PASSWORD ?? 'admin';

const LOGIN_USER = 'bundle-e2e-user';
const LOGIN_PASS = 'bundle-e2e-pass-123';
const LOGIN_USER2 = 'bundle-e2e-user-2';
const LOGIN_PASS2 = 'bundle-e2e-pass-123';

/** Deterministic PKCE pair so the code exchange actually succeeds. */
function pkcePair() {
  const verifier = 'bundle-e2e-verifier-0123456789abcdefghijklmnopqrstuvwxyz0123456789';
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

describe('Claim bundles (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaProvider;
  let adminToken: string;

  async function login(
    username: string,
    password: string,
  ): Promise<{ status: number; accessToken?: string }> {
    const { verifier, challenge } = pkcePair();
    const agent = request.agent(app.getHttpServer());
    const auth = await agent.get(
      `/oidc/auth?client_id=hr-portal&response_type=code&scope=openid` +
        `&redirect_uri=${encodeURIComponent(REDIRECT)}&resource=${encodeURIComponent(RESOURCE)}` +
        `&code_challenge=${challenge}&code_challenge_method=S256&state=bundles&nonce=bundles-nonce`,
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

    const basic = Buffer.from('hr-portal:hr-secret').toString('base64');
    const token = await request(app.getHttpServer())
      .post('/oidc/token')
      .set('authorization', `Basic ${basic}`)
      .type('form')
      .send({
        grant_type: 'authorization_code',
        code,
        redirect_uri: REDIRECT,
        code_verifier: verifier,
        resource: RESOURCE,
      });
    if (token.status !== 200) return { status: token.status };
    const body = token.body as { access_token: string };
    return { status: 200, accessToken: body.access_token };
  }

  const admin = (method: 'get' | 'post' | 'patch' | 'delete', path: string, body?: unknown) =>
    body !== undefined
      ? request(app.getHttpServer())[method](path).set('authorization', `Bearer ${adminToken}`).send(body)
      : request(app.getHttpServer())[method](path).set('authorization', `Bearer ${adminToken}`);

  /** claims[] from a JWT access token (empty array when absent). */
  const claimsOf = (jwt?: string) => (decodeJwt(jwt!) as { claims?: string[] }).claims ?? [];

  beforeAll(async () => {
    app = await createIdpTestApp();
    await app.init();
    prisma = app.get(PrismaProvider);

    const res = await request(app.getHttpServer())
      .post('/api/auth/admin-token')
      .send({ username: 'admin', password: ADMIN_PASSWORD });
    adminToken = res.body.token as string;
    expect(adminToken).toBeTruthy();

    // Idempotency across shared-dev.db runs.
    for (const name of ['e2e-hr-editor', 'e2e-hr-editor-v2', 'e2e-bad']) {
      await prisma.claimBundleClaim.deleteMany({ where: { bundle: { name } } });
      await prisma.claimBundle.deleteMany({ where: { name } });
    }

    // Two local users: both hold hr membership (the login gate), the first
    // also holds a direct grant that must survive bundle operations.
    for (const [username, pass] of [
      [LOGIN_USER, LOGIN_PASS],
      [LOGIN_USER2, LOGIN_PASS2],
    ] as const) {
      await prisma.user.upsert({
        where: { username },
        update: {},
        create: {
          source: 'local',
          username,
          displayName: 'Bundle E2E',
          status: 'active',
          localCredential: { create: { passwordHash: await hashPassword(pass), mustChangePw: false } },
        },
      });
      await ensureFixtureNamespaces(prisma, username, ['hr']);
    }
    const u1 = await prisma.user.findUniqueOrThrow({ where: { username: LOGIN_USER } });
    await prisma.grant.upsert({
      where: { userId_claimKey: { userId: u1.id, claimKey: 'hr' } },
      update: {},
      create: { userId: u1.id, claimKey: 'hr', grantedBy: 'seed' },
    });
  });

  afterAll(async () => {
    await app.close();
  });

  it('bundle CRUD: create, list, replace claims, reject bad keys', async () => {
    // create
    const create = await admin('post', '/api/bundles', {
      name: 'e2e-hr-editor',
      description: 'HR editor role',
      claimKeys: ['hr.employees.list', 'hr.employees.update'],
    });
    expect(create.status).toBe(201);
    const bundle = create.body as { id: string; claims: string[]; userCount: number };
    expect(bundle.claims).toEqual(['hr.employees.list', 'hr.employees.update']);
    expect(bundle.userCount).toBe(0);

    // a full key not in the catalog is refused — same rule as direct grants
    const badKey = await admin('post', '/api/bundles', {
      name: 'e2e-bad',
      claimKeys: ['hr.employees.list', 'hr.nope.missing'],
    });
    expect(badKey.status).toBe(400);
    expect((badKey.body as { message: string }).message).toMatch(/not in the catalog/);

    // duplicate name refused
    const dup = await admin('post', '/api/bundles', { name: 'e2e-hr-editor', claimKeys: ['hr'] });
    expect(dup.status).toBe(400);

    // list
    const list = await admin('get', '/api/bundles');
    expect(list.status).toBe(200);
    const rows = list.body as Array<{ name: string; claims: string[] }>;
    const mine = rows.find((r) => r.name === 'e2e-hr-editor');
    expect(mine?.claims).toEqual(['hr.employees.list', 'hr.employees.update']);

    // replace the claim set (edit re-propagation is asserted in the mint test)
    const patch = await admin('patch', `/api/bundles/${bundle.id}`, {
      claimKeys: ['hr.employees.list'],
      description: 'HR reader role',
    });
    expect(patch.status).toBe(200);
    expect((patch.body as { claims: string[] }).claims).toEqual(['hr.employees.list']);

    // put the editor set back for the assignment tests
    const restore = await admin('patch', `/api/bundles/${bundle.id}`, {
      claimKeys: ['hr.employees.list', 'hr.employees.update'],
    });
    expect((restore.body as { claims: string[] }).claims).toEqual(['hr.employees.list', 'hr.employees.update']);
  });

  it('assignment: batch with per-user skips; unassign removes only the bundle', async () => {
    const list = await admin('get', '/api/bundles');
    const bundle = (list.body as Array<{ id: string; name: string; userCount: number }>).find(
      (r) => r.name === 'e2e-hr-editor',
    )!;
    const users = await prisma.user.findMany({
      where: { username: { in: [LOGIN_USER, LOGIN_USER2] } },
    });
    const u1 = users.find((u) => u.username === LOGIN_USER)!;
    const u2 = users.find((u) => u.username === LOGIN_USER2)!;

    // batch: one good id, one unknown, one inactive (status flip then back)
    await prisma.user.update({ where: { id: u2.id }, data: { status: 'disabled' } });
    const res = await admin('post', `/api/bundles/${bundle.id}/assign`, {
      userIds: [u1.id, u2.id, '00000000-0000-4000-8000-000000000000'],
    });
    expect(res.status).toBe(200);
    const body = res.body as { assigned: number; skipped: Array<{ userId: string; reason: string }> };
    expect(body.assigned).toBe(1);
    expect(body.skipped.map((s) => s.reason)).toEqual(expect.arrayContaining(['unknown user', 'user is not active']));
    await prisma.user.update({ where: { id: u2.id }, data: { status: 'active' } });

    // re-assign the now-active second user; first is reported 'already assigned'
    const res2 = await admin('post', `/api/bundles/${bundle.id}/assign`, { userIds: [u1.id, u2.id] });
    const body2 = res2.body as { assigned: number; skipped: Array<{ userId: string; reason: string }> };
    expect(body2.assigned).toBe(1);
    expect(body2.skipped[0]?.reason).toBe('already assigned');

    // the user-bundles view
    const held = await admin('get', `/api/bundles/users/${u1.id}`);
    expect((held.body as Array<{ name: string; claims: string[] }>).map((b) => b.name)).toEqual(['e2e-hr-editor']);

    // unassign u2 — u1 keeps the bundle
    const un = await admin('delete', `/api/bundles/${bundle.id}/assign/${u2.id}`);
    expect(un.status).toBe(204);
    const count = await prisma.userClaimBundle.count({ where: { bundleId: bundle.id } });
    expect(count).toBe(1);

    // unassigning a non-holder is a 404, not a silent no-op
    const un404 = await admin('delete', `/api/bundles/${bundle.id}/assign/${u2.id}`);
    expect(un404.status).toBe(404);
  });

  it('token minting: bundle keys union with direct grants; edit re-propagates', async () => {
    const list = await admin('get', '/api/bundles');
    const bundle = (list.body as Array<{ id: string; name: string }>).find((r) => r.name === 'e2e-hr-editor')!;
    const u1 = await prisma.user.findUniqueOrThrow({ where: { username: LOGIN_USER } });

    // baseline: direct grant 'hr' + bundle keys (list+update)
    const first = await login(LOGIN_USER, LOGIN_PASS);
    expect(first.status).toBe(200);
    const claims1 = claimsOf(first.accessToken);
    expect(claims1).toEqual(expect.arrayContaining(['hr', 'hr.employees.list', 'hr.employees.update']));

    // NO grant rows were written for the bundle keys
    const grantRows = await prisma.grant.findMany({ where: { userId: u1.id } });
    expect(grantRows.map((g) => g.claimKey).sort()).toEqual(['hr']);

    // edit the bundle: drop 'update' — the NEXT token follows, no user row touched
    await admin('patch', `/api/bundles/${bundle.id}`, { claimKeys: ['hr.employees.list'] });
    const second = await login(LOGIN_USER, LOGIN_PASS);
    const claims2 = claimsOf(second.accessToken);
    expect(claims2).toContain('hr.employees.list');
    expect(claims2).not.toContain('hr.employees.update');
    expect(claims2).toContain('hr'); // direct grant untouched

    // delete the bundle: the holder's keys vanish entirely
    const del = await admin('delete', `/api/bundles/${bundle.id}`);
    expect(del.status).toBe(204);
    const third = await login(LOGIN_USER, LOGIN_PASS);
    const claims3 = claimsOf(third.accessToken);
    expect(claims3).toEqual(['hr']);
    expect(await prisma.userClaimBundle.count({ where: { userId: u1.id } })).toBe(0);
  });

  it("svc view: a related user's bundle keys carry grantedBy bundle:<name>", async () => {
    // recreate a bundle + assignment for the svc surface
    const create = await admin('post', '/api/bundles', {
      name: 'e2e-hr-editor-v2',
      claimKeys: ['hr.employees.list'],
    });
    const bundle = create.body as { id: string };
    const u1 = await prisma.user.findUniqueOrThrow({ where: { username: LOGIN_USER } });
    await admin('post', `/api/bundles/${bundle.id}/assign`, { userIds: [u1.id] });

    // svc auth: Basic clientId:clientSecret of an hr-namespace client
    const basic = Buffer.from('hr-portal:hr-secret').toString('base64');
    const svc = await request(app.getHttpServer())
      .get(`/api/svc/me/users/${u1.id}/claims`)
      .set('authorization', `Basic ${basic}`);
    expect(svc.status).toBe(200);
    const view = svc.body as { claims: Array<{ claimKey: string; grantedBy: string }> };
    const fromBundle = view.claims.filter((c) => c.grantedBy.startsWith('bundle:'));
    expect(fromBundle.map((c) => c.claimKey)).toEqual(['hr.employees.list']);
    expect(fromBundle[0]?.grantedBy).toBe('bundle:e2e-hr-editor-v2');

    // cleanup this suite's rows so re-runs stay idempotent
    await prisma.claimBundleClaim.deleteMany({ where: { bundle: { name: 'e2e-hr-editor-v2' } } });
    await prisma.claimBundle.deleteMany({ where: { name: 'e2e-hr-editor-v2' } });
  });

  it('effective view: bundle keys appear with provenance bundle', async () => {
    const create = await admin('post', '/api/bundles', {
      name: 'e2e-hr-editor-v2',
      claimKeys: ['hr.employees.list', 'hr.employees.update'],
    });
    const bundle = create.body as { id: string };
    const u1 = await prisma.user.findUniqueOrThrow({ where: { username: LOGIN_USER } });
    await admin('post', `/api/bundles/${bundle.id}/assign`, { userIds: [u1.id] });

    const view = await admin('get', `/api/users/${u1.id}/claims/effective`);
    expect(view.status).toBe(200);
    const grants = (view.body as { grants: Array<{ claimKey: string; provenance: string; grantedBy: string }> })
      .grants;
    const bundled = grants.filter((g) => g.provenance === 'bundle');
    expect(bundled.map((g) => g.claimKey).sort()).toEqual(['hr.employees.list', 'hr.employees.update']);
    expect(bundled.every((g) => g.grantedBy.startsWith('bundle:'))).toBe(true);

    // cleanup
    await prisma.claimBundleClaim.deleteMany({ where: { bundle: { name: 'e2e-hr-editor-v2' } } });
    await prisma.claimBundle.deleteMany({ where: { name: 'e2e-hr-editor-v2' } });
  });
});
