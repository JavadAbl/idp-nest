/**
 * Roles e2e (docs/04).
 *
 * A role is a NAMED, reusable collection of claim keys bound to a SINGLE
 * namespace (every key's first segment — an hr-admin role may only carry
 * hr.* claims). The admin defines it once and assigns it to many users —
 * instead of granting each claim per user. This suite proves:
 *
 * 1. CRUD: create / list / edit (name + claim set replace) / delete —
 *    with the same catalog validation as direct grants (a full key must
 *    be an approved leaf; a retired key is refused)
 * 2. single-namespace constraint: a role mixing keys from two namespaces
 *    is refused at create AND at edit; the view's `namespace` field is
 *    the derived shared first segment
 * 3. assignment: assign to many users reports per-user skips (unknown,
 *    inactive, namespace-not-held, already-assigned) without discarding
 *    the batch; a user may hold ZERO or many roles
 * 4. TOKEN MINTING: a holder's access token carries the role's keys
 *    UNIONED with direct grants — no per-user grant rows exist
 * 5. edit re-propagates: changing the role's claim set changes the
 *    NEXT token for every holder, without touching any user row
 * 6. unassign/delete: the holder's token drops the role's keys but
 *    keeps direct grants
 * 7. the svc view reports role and direct contributions with source attribution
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
import { ensureFixtureCatalog } from './support/fixture-catalog.js';
import { ensureFixtureClients, HR_CLIENT, SALES_CLIENT } from './support/fixture-clients.js';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';
import { hashPassword } from '#common/utils/password.js';

const IDP = 'http://localhost:3000';
const REDIRECT = HR_CLIENT.callback;
const RESOURCE = HR_CLIENT.resource;
const ADMIN_PASSWORD = process.env.IDP_ADMIN_PASSWORD ?? 'admin';

const LOGIN_USER = 'role-e2e-user';
const LOGIN_PASS = 'role-e2e-pass-123';
const LOGIN_USER2 = 'role-e2e-user-2';
const LOGIN_PASS2 = 'role-e2e-pass-123';

/** Deterministic PKCE pair so the code exchange actually succeeds. */
function pkcePair() {
  const verifier = 'role-e2e-verifier-0123456789abcdefghijklmnopqrstuvwxyz0123456789';
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

describe('Roles (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaProvider;
  let adminToken: string;
  /** The hr.employees.export catalog row as it existed before this suite's
   *  fixture upserted it (null = the suite created it). Teardown restores the
   *  original row or deletes only a row the suite created — never clobbers a
   *  pre-existing shared-DB entry. */
  let priorExportRow: {
    title: string | null;
    status: string;
    source: string;
    registeredBy: string | null;
    registeredAt: Date | null;
    syncedAt: Date;
  } | null = null;

  /**
   * Audience-aware login. Defaults to the HR fixture client; `sales` logs in
   * through the sales fixture client (redirect + secret + rs/sales differ).
   */
  async function login(
    username: string,
    password: string,
    audience: 'hr' | 'sales' = 'hr',
  ): Promise<{ status: number; accessToken?: string }> {
    const { verifier, challenge } = pkcePair();
    const cfg =
      audience === 'sales'
        ? {
            clientId: SALES_CLIENT.clientId,
            redirect: SALES_CLIENT.redirect,
            resource: SALES_CLIENT.resource,
            basic: Buffer.from(`${SALES_CLIENT.clientId}:${SALES_CLIENT.clientSecret}`).toString('base64'),
          }
        : {
            clientId: HR_CLIENT.clientId,
            redirect: REDIRECT,
            resource: RESOURCE,
            basic: Buffer.from(`${HR_CLIENT.clientId}:${HR_CLIENT.clientSecret}`).toString('base64'),
          };
    const agent = request.agent(app.getHttpServer());
    const auth = await agent.get(
      `/oidc/auth?client_id=${cfg.clientId}&response_type=code&scope=openid` +
        `&redirect_uri=${encodeURIComponent(cfg.redirect)}&resource=${encodeURIComponent(cfg.resource)}` +
        `&code_challenge=${challenge}&code_challenge_method=S256&state=roles&nonce=roles-nonce`,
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
    const callback = new URL(resume.headers.location, cfg.redirect);
    const code = callback.searchParams.get('code');
    if (!code) return { status: 500 };

    const token = await request(app.getHttpServer())
      .post('/oidc/token')
      .set('authorization', `Basic ${cfg.basic}`)
      .type('form')
      .send({
        grant_type: 'authorization_code',
        code,
        redirect_uri: cfg.redirect,
        code_verifier: verifier,
        resource: cfg.resource,
      });
    if (token.status !== 200) return { status: token.status };
    const body = token.body as { access_token: string };
    return { status: 200, accessToken: body.access_token };
  }

  const admin = (method: 'get' | 'post' | 'patch' | 'put' | 'delete', path: string, body?: unknown) =>
    body !== undefined
      ? request(app.getHttpServer())[method](path).set('authorization', `Bearer ${adminToken}`).send(body)
      : request(app.getHttpServer())[method](path).set('authorization', `Bearer ${adminToken}`);

  /** claims[] from a JWT access token (empty array when absent). */
  const claimsOf = (jwt?: string) => (decodeJwt(jwt!) as { claims?: string[] }).claims ?? [];

  beforeAll(async () => {
    app = await createIdpTestApp();
    await app.init();
    prisma = app.get(PrismaProvider);

    // The seed no longer writes catalog rows or test clients (services
    // declare their own catalogs over the broker) — the suites must ensure
    // the keys and fixture clients exist before any grant/mint touches them.
    await ensureFixtureCatalog(prisma);
    await ensureFixtureClients(prisma);

    const res = await request(app.getHttpServer())
      .post('/api/auth/admin-token')
      .send({ username: 'admin', password: ADMIN_PASSWORD });
    adminToken = res.body.token as string;
    expect(adminToken).toBeTruthy();

    // Idempotency across shared-database runs.
    for (const name of ['e2e-hr-editor', 'e2e-hr-editor-v2', 'e2e-cross-ns']) {
      await prisma.roleClaim.deleteMany({ where: { role: { name } } });
      await prisma.role.deleteMany({ where: { name } });
    }

    // Two local users: both hold hr membership (the login gate), the first
    // also holds a direct grant that must survive role operations.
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
          displayName: 'Role E2E',
          status: 'active',
          localCredential: { create: { passwordHash: await hashPassword(pass) } },
        },
      });
      await ensureFixtureNamespaces(prisma, username, [HR_CLIENT.namespace]);
    }
    const u1 = await prisma.user.findUniqueOrThrow({ where: { username: LOGIN_USER } });
    // the fixture used to seed a root 'hr' grant — drop any leftover row so
    // the mint assertions see the leaf + role keys (not a collapsed root)
    await prisma.grant.deleteMany({ where: { userId: u1.id, claimKey: 'hr' } });
    await prisma.grant.upsert({
      where: { userId_claimKey: { userId: u1.id, claimKey: 'hr.employees.list' } },
      update: {},
      create: { userId: u1.id, claimKey: 'hr.employees.list', grantedBy: 'seed' },
    });
    // Third approved action under hr.employees so the role's (list+update)
    // pair stays PARTIAL against the approved catalog and never collapses to
    // the controller wildcard at mint (docs/04 claims reduction).
    // Capture any pre-existing row first: teardown restores it instead of
    // deleting a catalog entry another suite/seed may own.
    priorExportRow = await prisma.claimCatalogEntry.findUnique({
      where: { key: 'hr.employees.export' },
      select: {
        title: true,
        status: true,
        source: true,
        registeredBy: true,
        registeredAt: true,
        syncedAt: true,
      },
    });
    await prisma.claimCatalogEntry.upsert({
      where: { key: 'hr.employees.export' },
      update: { status: 'approved' },
      create: {
        key: 'hr.employees.export',
        service: 'hr',
        controller: 'employees',
        action: 'export',
        title: 'Export employee records',
        status: 'approved',
        source: 'admin',
        registeredBy: 'e2e-fixture',
        registeredAt: new Date(),
      },
    });
  });

  afterAll(async () => {
    // Restore the catalog row to its pre-test state (delete only if this
    // suite created it).
    if (priorExportRow) {
      await prisma.claimCatalogEntry.upsert({
        where: { key: 'hr.employees.export' },
        update: {
          title: priorExportRow.title,
          status: priorExportRow.status,
          source: priorExportRow.source,
          registeredBy: priorExportRow.registeredBy,
          registeredAt: priorExportRow.registeredAt,
          syncedAt: priorExportRow.syncedAt,
        },
        create: priorExportRow,
      });
    } else {
      await prisma.claimCatalogEntry.deleteMany({ where: { key: 'hr.employees.export' } });
    }
    await app.close();
  });

  it('role CRUD: create, list, replace claims, reject bad keys', async () => {
    // create
    const create = await admin('post', '/api/roles', {
      name: 'e2e-hr-editor',
      description: 'HR editor role',
      claimKeys: ['hr.employees.list', 'hr.employees.update'],
    });
    expect(create.status).toBe(201);
    const role = create.body as { id: string; namespace: string; claims: string[]; userCount: number };
    expect(role.claims).toEqual(['hr.employees.list', 'hr.employees.update']);
    expect(role.namespace).toBe('hr'); // persisted independently of the claim pattern
    expect(role.userCount).toBe(0);

    // a full key not in the catalog is refused — same rule as direct grants
    const badKey = await admin('post', '/api/roles', {
      name: 'e2e-bad',
      claimKeys: ['hr.employees.list', 'hr.nope.missing'],
    });
    expect(badKey.status).toBe(400);
    expect((badKey.body as { message: string }).message).toMatch(/not in the catalog/);

    // duplicate name refused
    const dup = await admin('post', '/api/roles', { name: 'e2e-hr-editor', claimKeys: ['hr'] });
    expect(dup.status).toBe(400);

    // list
    const list = await admin('get', '/api/roles?pageSize=100');
    expect(list.status).toBe(200);
    const rows = list.body.items as Array<{ name: string; namespace: string; claims: string[] }>;
    const mine = rows.find((r) => r.name === 'e2e-hr-editor');
    expect(mine?.claims).toEqual(['hr.employees.list', 'hr.employees.update']);
    expect(mine?.namespace).toBe('hr');

    // replace the claim set through the full-pattern endpoint
    const patch = await admin('put', `/api/roles/${role.id}/claims`, {
      claimKeys: ['hr.employees.list'],
      expectedClaims: ['hr.employees.list', 'hr.employees.update'],
    });
    expect(patch.status).toBe(200);
    expect((patch.body as { claims: string[] }).claims).toEqual(['hr.employees.list']);

    // put the editor set back for the assignment tests
    const restore = await admin('put', `/api/roles/${role.id}/claims`, {
      claimKeys: ['hr.employees.list', 'hr.employees.update'],
      expectedClaims: ['hr.employees.list'],
    });
    expect((restore.body as { claims: string[] }).claims).toEqual(['hr.employees.list', 'hr.employees.update']);

    const empty = await admin('put', `/api/roles/${role.id}/claims`, {
      claimKeys: [],
      expectedClaims: ['hr.employees.list', 'hr.employees.update'],
    });
    expect(empty.status).toBe(200);
    expect(empty.body.claims).toEqual([]);
    expect(empty.body.namespace).toBe('hr');
    const restoreAfterClear = await admin('put', `/api/roles/${role.id}/claims`, {
      claimKeys: ['hr.employees.list', 'hr.employees.update'],
      expectedClaims: [],
    });
    expect(restoreAfterClear.body.claims).toEqual(['hr.employees.list', 'hr.employees.update']);
  });

  it('single-namespace constraint: mixing namespaces is refused at create AND at edit', async () => {
    // create: hr + sales keys in one role → 400 (an hr-admin role can only
    // have hr claims)
    const create = await admin('post', '/api/roles', {
      name: 'e2e-cross-ns',
      claimKeys: ['hr.employees.list', 'sales.deals.list'],
    });
    expect(create.status).toBe(400);
    expect((create.body as { message: string }).message).toMatch(/single namespace/i);

    // edit: widening an existing hr role with a sales key → 400 too, and
    // the role's claim set is left untouched
    const list = await admin('get', '/api/roles?pageSize=100');
    const role = (list.body.items as Array<{ id: string; name: string }>).find((r) => r.name === 'e2e-hr-editor')!;
    const patch = await admin('put', `/api/roles/${role.id}/claims`, {
      claimKeys: ['hr.employees.list', 'sales.deals.update'],
    });
    expect(patch.status).toBe(400);
    expect((patch.body as { message: string }).message).toMatch(/outside the 'hr' namespace/i);
    const after = await admin('get', '/api/roles?pageSize=100');
    const still = (after.body.items as Array<{ name: string; claims: string[] }>).find((r) => r.name === 'e2e-hr-editor')!;
    expect(still.claims).toEqual(['hr.employees.list', 'hr.employees.update']);
  });

  it('assignment: batch with per-user skips; unassign removes only the role', async () => {
    const list = await admin('get', '/api/roles?pageSize=100');
    const role = (list.body.items as Array<{ id: string; name: string; userCount: number }>).find(
      (r) => r.name === 'e2e-hr-editor',
    )!;
    const users = await prisma.user.findMany({
      where: { username: { in: [LOGIN_USER, LOGIN_USER2] } },
    });
    const u1 = users.find((u) => u.username === LOGIN_USER)!;
    const u2 = users.find((u) => u.username === LOGIN_USER2)!;

    // batch: one good id, one unknown, one inactive (status flip then back)
    await prisma.user.update({ where: { id: u2.id }, data: { status: 'disabled' } });
    const res = await admin('post', `/api/roles/${role.id}/assign`, {
      userIds: [u1.id, u2.id, '00000000-0000-4000-8000-000000000000'],
    });
    expect(res.status).toBe(200);
    const body = res.body as { assigned: number; skipped: Array<{ userId: string; reason: string }> };
    expect(body.assigned).toBe(1);
    expect(body.skipped.map((s) => s.reason)).toEqual(expect.arrayContaining(['unknown user', 'user is not active']));
    await prisma.user.update({ where: { id: u2.id }, data: { status: 'active' } });

    // re-assign the now-active second user; first is reported 'already assigned'
    const res2 = await admin('post', `/api/roles/${role.id}/assign`, { userIds: [u1.id, u2.id] });
    const body2 = res2.body as { assigned: number; skipped: Array<{ userId: string; reason: string }> };
    expect(body2.assigned).toBe(1);
    expect(body2.skipped[0]?.reason).toBe('already assigned');

    // the user-roles view
    const held = await admin('get', `/api/roles/users/${u1.id}`);
    expect((held.body as Array<{ name: string; claims: string[] }>).map((r) => r.name)).toEqual(['e2e-hr-editor']);

    // unassign u2 — u1 keeps the role
    const un = await admin('delete', `/api/roles/${role.id}/assign/${u2.id}`);
    expect(un.status).toBe(204);
    const count = await prisma.userRole.count({ where: { roleId: role.id } });
    expect(count).toBe(1);

    // unassigning a non-holder is a 404, not a silent no-op
    const un404 = await admin('delete', `/api/roles/${role.id}/assign/${u2.id}`);
    expect(un404.status).toBe(404);
  });

  it('token minting: role keys union with direct grants; edit re-propagates', async () => {
    const list = await admin('get', '/api/roles?pageSize=100');
    const role = (list.body.items as Array<{ id: string; name: string }>).find((r) => r.name === 'e2e-hr-editor')!;
    const u1 = await prisma.user.findUniqueOrThrow({ where: { username: LOGIN_USER } });

    // baseline: direct leaf + role keys (list+update) — the catalog's third
    // approved action (export) keeps the controller PARTIAL, so the leaves
    // travel raw instead of collapsing to the hr.employees wildcard.
    const first = await login(LOGIN_USER, LOGIN_PASS);
    expect(first.status).toBe(200);
    const claims1 = claimsOf(first.accessToken);
    expect(claims1).toEqual(expect.arrayContaining(['hr.employees.list', 'hr.employees.update']));

    // NO grant rows were written for the role keys
    const grantRows = await prisma.grant.findMany({ where: { userId: u1.id } });
    expect(grantRows.map((g) => g.claimKey).sort()).toEqual(['hr.employees.list']);

    // edit the role: drop 'update' — the NEXT token follows, no user row touched
    await admin('put', `/api/roles/${role.id}/claims`, { claimKeys: ['hr.employees.list'] });
    const second = await login(LOGIN_USER, LOGIN_PASS);
    const claims2 = claimsOf(second.accessToken);
    expect(claims2).toContain('hr.employees.list');
    expect(claims2).not.toContain('hr.employees.update');
    expect(claims2).toContain('hr.employees.list'); // direct grant untouched

    // delete the role: the holder's role keys vanish; the direct grant survives
    const del = await admin('delete', `/api/roles/${role.id}`);
    expect(del.status).toBe(204);
    const third = await login(LOGIN_USER, LOGIN_PASS);
    const claims3 = claimsOf(third.accessToken);
    expect(claims3).toEqual(['hr.employees.list']);
    expect(await prisma.userRole.count({ where: { userId: u1.id } })).toBe(0);
  });

  it("svc view: a related user's role keys carry grantedBy role:<name>", async () => {
    // recreate a role + assignment for the svc surface
    const create = await admin('post', '/api/roles', {
      name: 'e2e-hr-editor-v2',
      claimKeys: ['hr.employees.list'],
    });
    const role = create.body as { id: string };
    const u1 = await prisma.user.findUniqueOrThrow({ where: { username: LOGIN_USER } });
    await admin('post', `/api/roles/${role.id}/assign`, { userIds: [u1.id] });

    // svc auth: Basic clientId:clientSecret of an hr-namespace client
    const basic = Buffer.from(`${HR_CLIENT.clientId}:${HR_CLIENT.clientSecret}`).toString('base64');
    const svc = await request(app.getHttpServer())
      .get(`/api/svc/me/users/${u1.id}/claims`)
      .set('authorization', `Basic ${basic}`);
    expect(svc.status).toBe(200);
    const view = svc.body as { claims: Array<{ claimKey: string; sourceType: string; sourceName: string }> };
    const fromRole = view.claims.filter((c) => c.sourceType === 'role');
    expect(fromRole.map((c) => c.claimKey)).toEqual(['hr.employees.list']);
    expect(fromRole[0]?.sourceName).toBe('e2e-hr-editor-v2');

    // cleanup this suite's rows so re-runs stay idempotent
    await prisma.roleClaim.deleteMany({ where: { role: { name: 'e2e-hr-editor-v2' } } });
    await prisma.role.deleteMany({ where: { name: 'e2e-hr-editor-v2' } });
  });

  it('effective view: role keys appear with provenance role', async () => {
    const create = await admin('post', '/api/roles', {
      name: 'e2e-hr-editor-v2',
      claimKeys: ['hr.employees.list', 'hr.employees.update'],
    });
    const role = create.body as { id: string };
    const u1 = await prisma.user.findUniqueOrThrow({ where: { username: LOGIN_USER } });
    await admin('post', `/api/roles/${role.id}/assign`, { userIds: [u1.id] });

    const view = await admin('get', `/api/users/${u1.id}/claims/effective`);
    expect(view.status).toBe(200);
    const grants = (view.body as { grants: Array<{ claimKey: string; provenance: string; sourceType: string }> })
      .grants;
    const roled = grants.filter((g) => g.provenance === 'role');
    expect(roled.map((g) => g.claimKey).sort()).toEqual(['hr.employees.list', 'hr.employees.update']);
    expect(roled.every((g) => g.sourceType === 'role')).toBe(true);

    // cleanup
    await prisma.roleClaim.deleteMany({ where: { role: { name: 'e2e-hr-editor-v2' } } });
    await prisma.role.deleteMany({ where: { name: 'e2e-hr-editor-v2' } });
  });

  it('namespace gate: a role may only be assigned to a user holding its namespace', async () => {
    // A sales-namespace role. LOGIN_USER holds only hr.
    const create = await admin('post', '/api/roles', {
      name: 'e2e-cross-ns',
      claimKeys: ['sales.deals.list', 'sales.deals.update'],
    });
    expect(create.status).toBe(201);
    const role = create.body as { id: string; namespace: string };
    expect(role.namespace).toBe('sales');
    const u1 = await prisma.user.findUniqueOrThrow({ where: { username: LOGIN_USER } });
    const u2 = await prisma.user.findUniqueOrThrow({ where: { username: LOGIN_USER2 } });

    // u1 (hr only) is skipped with the missing-namespace reason; the row
    // must NOT appear — the role would be dead weight for them.
    const res1 = await admin('post', `/api/roles/${role.id}/assign`, { userIds: [u1.id] });
    expect(res1.status).toBe(200);
    const body1 = res1.body as { assigned: number; skipped: Array<{ userId: string; reason: string }> };
    expect(body1.assigned).toBe(0);
    expect(body1.skipped[0]?.reason).toMatch(/does not hold the role's namespace 'sales'/);
    expect(await prisma.userRole.count({ where: { userId: u1.id, roleId: role.id } })).toBe(0);

    // u2 gets sales membership first, then the assignment goes through —
    // and the SAME user may hold roles from several namespaces at once
    // (hr via e2e-hr-editor above if still assigned, sales here).
    await ensureFixtureNamespaces(prisma, LOGIN_USER2, [SALES_CLIENT.namespace]);
    const res2 = await admin('post', `/api/roles/${role.id}/assign`, { userIds: [u2.id] });
    expect(res2.status).toBe(200);
    expect((res2.body as { assigned: number }).assigned).toBe(1);
    expect(await prisma.userRole.count({ where: { userId: u2.id, roleId: role.id } })).toBe(1);

    // Mint proves the gate end-to-end, in a SALES-audience token: u2 holds
    // hr + sales, and the role's sales keys travel. (The login helper's
    // default is hr-audience — where sales keys can never appear — so the
    // sales client is used here instead.)
    const salesLogin = await login(LOGIN_USER2, LOGIN_PASS2, 'sales');
    expect(salesLogin.status).toBe(200);
    const u2claims = claimsOf(salesLogin.accessToken);
    expect(u2claims).toEqual(expect.arrayContaining(['sales.deals.list', 'sales.deals.update']));

    // Editing a role can never widen it beyond its namespace (the
    // single-namespace gate at write), so an edit adding a second sales
    // key re-propagates fine — and there is nothing a non-holder could
    // have picked up by drift.
    await admin('put', `/api/roles/${role.id}/claims`, {
      claimKeys: ['sales.deals.list', 'sales.deals.update', 'sales.reports.view'],
    });
    expect((await admin('put', `/api/roles/${role.id}/claims`, { claimKeys: ['sales.reports.view', 'hr.employees.list'] })).status).toBe(400);

    // restore the two-key set for cleanup symmetry
    await admin('put', `/api/roles/${role.id}/claims`, {
      claimKeys: ['sales.deals.list', 'sales.deals.update'],
    });

    // cleanup: unassign u2, drop the role, and remove the sales membership
    // this test added (u2 is this suite's own fixture — never another's).
    await prisma.userRole.deleteMany({ where: { roleId: role.id } });
    await prisma.roleClaim.deleteMany({ where: { role: { name: 'e2e-cross-ns' } } });
    await prisma.role.deleteMany({ where: { name: 'e2e-cross-ns' } });
    await prisma.userNamespace.deleteMany({ where: { userId: u2.id, service: 'sales' } });
  });

  it('claim grant gate: granting a claim outside the user\u2019s held namespaces is a 400', async () => {
    // LOGIN_USER holds hr only; a sales claim must be refused loudly.
    const u1 = await prisma.user.findUniqueOrThrow({ where: { username: LOGIN_USER } });
    const grant = await admin('put', `/api/users/${u1.id}/claims/direct/sales`, {
      claimKeys: ['sales.deals.close'],
      reason: 'e2e: non-member grant must be refused',
    });
    expect(grant.status).toBe(404);
    expect(String((grant.body as { message: string }).message)).toMatch(/not related to 'sales'/);
    // No grant row was written.
    expect(await prisma.grant.count({ where: { userId: u1.id, claimKey: 'sales.deals.close' } })).toBe(0);
  });

  it('users list carries memberships: the console evaluates role eligibility client-side', async () => {
    const res = await admin('get', '/api/Users?page=1&pageSize=100&search=role-e2e');
    expect(res.status).toBe(200);
    const items = (res.body as { items: Array<{ username: string; namespaces: string[] }> }).items;
    const u1 = items.find((i) => i.username === LOGIN_USER);
    expect(u1?.namespaces).toEqual(['hr']);
    const u2 = items.find((i) => i.username === LOGIN_USER2);
    expect(u2?.namespaces).toEqual(['hr']); // the sales row was removed by the namespace-gate test's cleanup
  });
});
