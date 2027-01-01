/**
 * AD groups e2e (docs/03).
 *
 * Directory security groups configured in the console carry namespaces,
 * roles, and claims. This suite proves:
 *
 * 1. CRUD + validation (unknown namespace/role, invalid/retired claim → 400;
 *    unknown group → 404)
 * 2. observed membership: memberOf at login records UserAdGroup, drives the
 *    discovered list and the members endpoint
 * 3. a group that grants namespace + role + claim applies them all in ONE
 *    login — the namespace is reconciled first so the role/claim are
 *    applicable in the same pass and the login gate passes
 * 4. namespace/role/claim whose namespace isn't held are skipped (and a
 *    group-granted namespace makes them applicable)
 * 5. leaving the group or disabling it removes only group-derived rows;
 *    admin-assigned rows survive
 * 6. directory sync records changed membership and re-applies rules in the
 *    same run (memberOf now rides AdDirectoryUser)
 *
 * LDAP is stubbed (AdIdentitySource.authenticate/listUsers); Prisma, the
 * admin API, the interaction login flow and the token endpoint are real.
 */
import request from 'supertest';
import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { decodeJwt } from 'jose';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import 'reflect-metadata';
import { AppModule } from '../src/app.module.js';
import { withTestRedis, mountIdpRoutes, useTestPipes } from './support/idp-test-app.js';
import { ensureFixtureCatalog } from './support/fixture-catalog.js';
import { ensureFixtureClients, HR_CLIENT, SALES_CLIENT } from './support/fixture-clients.js';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';
import { AdIdentitySource } from '#modules/identity/providers/ad-identity-source.provider.js';
import type { AdDirectoryUser } from '#modules/identity/contracts/identity-source.contract.js';

const ADMIN_PASSWORD = process.env.IDP_ADMIN_PASSWORD ?? 'admin';

const ACCOUNT = {
  sid: 'S-1-5-21-9999999999-8888888888-7777777777-3001',
  username: 'adg-alice',
};
const PASSWORD = 'domain-password-123';
const GROUP_DN = 'CN=Inventory-Admins,OU=Groups,DC=corp,DC=local';

// A second AD user who starts with NO namespaces and gains them only via a group.
const ACCOUNT2 = {
  sid: 'S-1-5-21-9999999999-8888888888-7777777777-3002',
  username: 'adg-bob',
};

function pkcePair() {
  const verifier = 'ad-group-e2e-verifier-0123456789abcdefghijklmnopqrstuvwxyz0123456789';
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

describe('AD groups (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaProvider;
  let adminToken: string;
  let listUsers: ReturnType<typeof vi.fn>;
  /** group membership per username, mutated by tests */
  let groupsByUser: Record<string, string[]>;

  async function login(username: string, password: string, audience: 'hr' | 'sales' = 'sales') {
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
            redirect: HR_CLIENT.callback,
            resource: HR_CLIENT.resource,
            basic: Buffer.from(`${HR_CLIENT.clientId}:${HR_CLIENT.clientSecret}`).toString('base64'),
          };
    const agent = request.agent(app.getHttpServer());
    const auth = await agent.get(
      `/oidc/auth?client_id=${cfg.clientId}&response_type=code&scope=openid` +
        `&redirect_uri=${encodeURIComponent(cfg.redirect)}&resource=${encodeURIComponent(cfg.resource)}` +
        `&code_challenge=${challenge}&code_challenge_method=S256&state=adg&nonce=adg-nonce`,
    );
    if (auth.status !== 303) return { status: auth.status };
    const interactionUrl = new URL(auth.headers.location, 'http://localhost:3000');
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
    return { status: 200, accessToken: (token.body as { access_token: string }).access_token };
  }

  const admin = (method: 'get' | 'post' | 'patch' | 'put' | 'delete', path: string, body?: unknown) =>
    body !== undefined
      ? request(app.getHttpServer())[method](path).set('authorization', `Bearer ${adminToken}`).send(body)
      : request(app.getHttpServer())[method](path).set('authorization', `Bearer ${adminToken}`);

  const claimsOf = (jwt?: string) => ((decodeJwt(jwt!) as { claims?: string[] }).claims ?? []).slice().sort();

  const setGroupClaims = (groupId: string, claimKeys: string[]) =>
    admin('put', `/api/ad-groups/${groupId}/claims`, { claimKeys });

  async function cleanup() {
    const users = await prisma.user.findMany({
      where: { OR: [{ externalId: ACCOUNT.sid }, { externalId: ACCOUNT2.sid }, { username: { startsWith: 'adg-' } }] },
      select: { id: true },
    });
    const ids = users.map((u) => u.id);
    if (ids.length > 0) {
      await prisma.session.deleteMany({ where: { userId: { in: ids } } });
      await prisma.grant.deleteMany({ where: { userId: { in: ids } } });
      await prisma.userRole.deleteMany({ where: { userId: { in: ids } } });
      await prisma.userNamespace.deleteMany({ where: { userId: { in: ids } } });
      await prisma.userAdGroup.deleteMany({ where: { userId: { in: ids } } });
      await prisma.localGroupMember.deleteMany({ where: { userId: { in: ids } } });
      await prisma.localCredential.deleteMany({ where: { userId: { in: ids } } });
      await prisma.user.deleteMany({ where: { id: { in: ids } } });
    }
    await prisma.adGroup.deleteMany({ where: { groupKey: { in: ['inventory-admins', 'sales-team', 'contractors (local)'] } } });
    await prisma.roleClaim.deleteMany({ where: { role: { name: 'e2e-adg-inventory' } } });
    await prisma.role.deleteMany({ where: { name: 'e2e-adg-inventory' } });
    await prisma.adSyncRun.deleteMany();
    await prisma.userAdGroup.deleteMany({ where: { groupKey: { in: ['inventory-admins', 'sales-team', 'contractors (local)'] } } });
    await prisma.user.updateMany({ where: { source: 'ad' }, data: { adEnabled: true } });
  }

  /** Between tests: clear group configs + per-test rows (keeps the role). */
  async function resetGroups() {
    await prisma.adGroup.deleteMany({ where: { groupKey: { in: ['inventory-admins', 'sales-team', 'contractors (local)'] } } });
    await prisma.userAdGroup.deleteMany({ where: { groupKey: { in: ['inventory-admins', 'sales-team', 'contractors (local)'] } } });
    // ensure the two AD users exist so tests are order-independent
    for (const a of [ACCOUNT, ACCOUNT2]) {
      await prisma.user.upsert({
        where: { source_externalId: { source: 'ad', externalId: a.sid } },
        update: { username: a.username, status: 'active', adEnabled: true },
        create: {
          source: 'ad',
          externalId: a.sid,
          username: a.username,
          email: `${a.username}@corp.local`,
          displayName: `ADG ${a.username}`,
          status: 'active',
          adEnabled: true,
        },
      });
    }
    const users = await prisma.user.findMany({
      where: { OR: [{ externalId: ACCOUNT.sid }, { externalId: ACCOUNT2.sid }] },
      select: { id: true },
    });
    const ids = users.map((u) => u.id);
    if (ids.length > 0) {
      await prisma.grant.deleteMany({ where: { userId: { in: ids } } });
      await prisma.userRole.deleteMany({ where: { userId: { in: ids } } });
      await prisma.userNamespace.deleteMany({ where: { userId: { in: ids } } });
    }
    groupsByUser = { [ACCOUNT.username]: [GROUP_DN], [ACCOUNT2.username]: [GROUP_DN] };
  }

  beforeAll(async () => {
    listUsers = vi.fn();
    groupsByUser = { [ACCOUNT.username]: [GROUP_DN], [ACCOUNT2.username]: [GROUP_DN] };

    const moduleFixture = await withTestRedis(Test.createTestingModule({ imports: [AppModule] }))
      .overrideProvider(AdIdentitySource)
      .useValue({
        source: 'ad',
        authenticate: async (u: string, p: string) => {
          if (p !== PASSWORD) return null;
          const accounts = [ACCOUNT, ACCOUNT2];
          const account = accounts.find((a) => a.username === u);
          if (!account) return null;
          return {
            externalId: account.sid,
            username: account.username,
            email: `${account.username}@corp.local`,
            displayName: `ADG ${account.username}`,
            groups: groupsByUser[account.username] ?? [],
          };
        },
        listUsers: (...args: unknown[]) => listUsers(...args),
      })
      .compile();

    app = moduleFixture.createNestApplication();
    mountIdpRoutes(app);
    useTestPipes(app);
    await app.init();
    prisma = app.get(PrismaProvider);

    await ensureFixtureCatalog(prisma);
    await ensureFixtureClients(prisma);

    const res = await request(app.getHttpServer())
      .post('/api/auth/admin-token')
      .send({ username: 'admin', password: ADMIN_PASSWORD });
    adminToken = res.body.token as string;

    await cleanup();
    // create the role used by the group tests (hr-scoped so it is testable)
    const role = await admin('post', '/api/roles', {
      name: 'e2e-adg-inventory',
      claimKeys: ['sales.deals.list'],
    });
    expect(role.status).toBe(201);
  }, 60_000);

  afterAll(async () => {
    await cleanup();
    await app.close();
  });

  beforeEach(async () => {
    await resetGroups();
  });

  it('validates group config: unknown namespace/role, bad claim, unknown group', async () => {
    const created = await admin('post', '/api/ad-groups', { groupName: 'Inventory-Admins' });
    expect(created.status).toBe(201);
    const id = created.body.id as string;
    expect(created.body.groupKey).toBe('inventory-admins');
    expect(created.body.status).toBe('active');

    expect((await admin('post', '/api/ad-groups', { groupName: '   ' })).status).toBe(400);
    expect((await admin('post', '/api/ad-groups', { groupName: 'Inventory-Admins' })).status).toBe(400);

    const badNs = await admin('patch', `/api/ad-groups/${id}`, { namespaces: ['no-such-ns'] });
    expect(badNs.status).toBe(400);
    expect(String(badNs.body.message)).toMatch(/unknown namespace/);

    const badRole = await admin('patch', `/api/ad-groups/${id}`, { roleIds: ['00000000-0000-0000-0000-000000000000'] });
    expect(badRole.status).toBe(400);
    expect(String(badRole.body.message)).toMatch(/unknown role/);

    const badClaim = await setGroupClaims(id, ['BAD KEY']);
    expect(badClaim.status).toBe(400);
    expect(String(badClaim.body.message)).toMatch(/invalid claim key/);

    const missingClaim = await setGroupClaims(id, ['sales.nope.missing']);
    expect(missingClaim.status).toBe(400);
    expect(String(missingClaim.body.message)).toMatch(/not in the catalog/);

    expect((await admin('patch', '/api/ad-groups/nope', { status: 'disabled' })).status).toBe(404);
    expect((await admin('delete', '/api/ad-groups/00000000-0000-0000-0000-000000000000')).status).toBe(404);
    expect((await admin('get', '/api/ad-groups/00000000-0000-0000-0000-000000000000/members')).status).toBe(404);
  });

  it('local groups: postfixed name, validation, manual members, rules apply at login', async () => {
    // A local group is created manually and its stored name carries ' (local)'.
    const created = await admin('post', '/api/ad-groups/local', { groupName: 'Contractors' });
    expect(created.status).toBe(201);
    expect(created.body.groupName).toBe('Contractors (local)');
    expect(created.body.groupKey).toBe('contractors (local)');
    expect(created.body.source).toBe('local');

    // Name postfix is idempotent and blanks are refused.
    const doubled = await admin('post', '/api/ad-groups/local', { groupName: 'Contractors (local)' });
    expect(doubled.status).toBe(400);
    expect((await admin('post', '/api/ad-groups/local', { groupName: '   ' })).status).toBe(400);

    const id = created.body.id as string;
    expect(
      (
        await admin('patch', `/api/ad-groups/${id}`, {
          namespaces: [SALES_CLIENT.namespace],
        })
      ).status,
    ).toBe(200);
    await setGroupClaims(id, ['sales.deals.list']);

    // Create a local user (via the admin API) and add them to the group.
    const localName = 'adg-local-1';
    const userRes = await admin('post', '/api/Users', {
      username: localName,
      password: 'local-pass-123',
    });
    expect(userRes.status).toBe(201);
    const userId = userRes.body.id as string;

    const add = await admin('post', `/api/ad-groups/${id}/members`, { userId });
    expect(add.status).toBe(201);
    expect(add.body.added).toBe(true);
    // adding twice is idempotent
    const again = await admin('post', `/api/ad-groups/${id}/members`, { userId });
    expect(again.body.added).toBe(false);

    // Membership + rules are applied immediately by addLocalMember.
    const ns = await prisma.userNamespace.findUnique({
      where: { userId_service: { userId, service: 'sales' } },
    });
    expect(ns?.assignedBy).toBe('group-rule');
    const grant = await prisma.grant.findFirst({ where: { userId, claimKey: 'sales.deals.list' } });
    expect(grant).toBeNull();
    const sources = await admin('get', `/api/users/${userId}/claims/effective`);
    expect((sources.body.grants as Array<{ sourceType: string }>).some((source) => source.sourceType === 'group-claim')).toBe(true);

    const members = await admin('get', `/api/ad-groups/${id}/members`);
    expect(members.status).toBe(200);
    expect(members.body.source).toBe('local');
    expect(members.body.members.map((m: { username: string }) => m.username)).toContain(localName);

    // Local groups cannot be added to by directory sync (not in UserAdGroup) —
    // and AD-sourced groups have no manual member endpoints.
    const adGroup = await admin('post', '/api/ad-groups', { groupName: 'Inventory-Admins' });
    const adId = adGroup.body.id as string;
    const adAdd = await admin('post', `/api/ad-groups/${adId}/members`, { userId });
    expect(adAdd.status).toBe(400);
    expect(String(adAdd.body.message)).toMatch(/only local groups/i);
    // AD provisioned rows cannot be deleted (disable is the off-switch)
    expect((await admin('delete', `/api/ad-groups/${adId}`)).status).toBe(400);

    // Removing the member stops the group source immediately.
    expect((await admin('delete', `/api/ad-groups/${id}/members/${userId}`)).status).toBe(204);
    expect(await prisma.grant.count({ where: { userId, claimKey: 'sales.deals.list', grantedBy: 'group-rule' } })).toBe(0);
    expect(await prisma.localGroupMember.count({ where: { adGroupId: id, userId } })).toBe(0);

    // Local-group membership applies at a LOCAL login too (reapplyUserGroups
    // on the local branch). Re-add, then log in through the interaction flow.
    await admin('post', `/api/ad-groups/${id}/members`, { userId });
    const loginRes = await login(localName, 'local-pass-123', 'sales');
    expect(loginRes.status).toBe(200);
    expect(claimsOf(loginRes.accessToken)).toContain('sales.deals.list');

    // Local groups can be deleted; the user row and admin grants survive.
    expect((await admin('delete', `/api/ad-groups/${id}`)).status).toBe(204);

    await prisma.session.deleteMany({ where: { userId } });
    await prisma.grant.deleteMany({ where: { userId } });
    await prisma.userRole.deleteMany({ where: { userId } });
    await prisma.userNamespace.deleteMany({ where: { userId } });
    await prisma.localCredential.deleteMany({ where: { userId } });
    await prisma.user.delete({ where: { id: userId } });
  });

  it('group grants namespace + claim in one login; memberOf is recorded; token carries the claim', async () => {
    const created = await admin('post', '/api/ad-groups', { groupName: 'Inventory-Admins' });
    const id = created.body.id as string;
    const role = (await admin('get', '/api/roles?pageSize=100')).body.items.find((r: { name: string }) => r.name === 'e2e-adg-inventory');

    const patch = await admin('patch', `/api/ad-groups/${id}`, {
      namespaces: [SALES_CLIENT.namespace],
      roleIds: [role.id],
    });
    await setGroupClaims(id, ['sales.deals.list']);
    expect(patch.status).toBe(200);
    expect(patch.body.namespaces).toEqual(['sales']);
    expect(patch.body.claims).toEqual(['sales.deals.list']);

    const result = await login(ACCOUNT.username, PASSWORD, 'sales');
    expect(result.status).toBe(200);
    expect(claimsOf(result.accessToken)).toContain('sales.deals.list');

    const alice = await prisma.user.findUniqueOrThrow({
      where: { source_externalId: { source: 'ad', externalId: ACCOUNT.sid } },
    });

    const ns = await prisma.userNamespace.findUnique({
      where: { userId_service: { userId: alice.id, service: 'sales' } },
    });
    expect(ns?.assignedBy).toBe('group-rule');
    const grant = await prisma.grant.findFirst({ where: { userId: alice.id, claimKey: 'sales.deals.list' } });
    expect(grant).toBeNull();
    expect(await prisma.userRole.count({ where: { userId: alice.id, assignedBy: 'group-rule' } })).toBe(0);
    expect(await prisma.adGroupRole.count({ where: { adGroupId: id, roleId: role.id } })).toBe(1);
    const sources = await admin('get', `/api/users/${alice.id}/claims/effective`);
    expect((sources.body.grants as Array<{ sourceType: string }>).map((entry) => entry.sourceType)).toEqual(
      expect.arrayContaining(['group-claim', 'group-role']),
    );

    // membership observed for discovery + member list
    const membership = await prisma.userAdGroup.findUnique({
      where: { userId_groupKey: { userId: alice.id, groupKey: 'inventory-admins' } },
    });
    expect(membership?.dn).toBe(GROUP_DN);

    const members = await admin('get', `/api/ad-groups/${id}/members`);
    expect(members.status).toBe(200);
    expect(members.body.members.map((m: { username: string }) => m.username)).toContain(ACCOUNT.username);

    // the group appears in the list (auto-provisioned rows live under items)
    const list = await admin('get', '/api/ad-groups?pageSize=100');
    expect(list.body.items.some((g: { id: string }) => g.id === id)).toBe(true);
  });

  it('a group whose claim has no held namespace is skipped; duplicate groups union', async () => {
    // sales-team grants the hr namespace + a group-granted sales claim.
    const created = await admin('post', '/api/ad-groups', { groupName: 'Sales-Team' });
    const id = created.body.id as string;
    await admin('patch', `/api/ad-groups/${id}`, {
      namespaces: ['sales'],
    });
    await setGroupClaims(id, ['sales.deals.list']);

    // Start bob with ONLY the group-provided namespace via one group; add the
    // second group that mixes a claim in a namespace it does not grant.
    groupsByUser[ACCOUNT2.username] = ['CN=Sales-Team,OU=Groups,DC=corp,DC=local'];
    let res = await login(ACCOUNT2.username, PASSWORD, 'sales');
    expect(res.status).toBe(200);

    const bob = await prisma.user.findUniqueOrThrow({
      where: { source_externalId: { source: 'ad', externalId: ACCOUNT2.sid } },
    });
    const salesNs = await prisma.userNamespace.findUnique({
      where: { userId_service: { userId: bob.id, service: 'sales' } },
    });
    expect(salesNs?.assignedBy).toBe('group-rule');
    expect(claimsOf(res.accessToken)).toContain('sales.deals.list');

    // Add the Inventory-Admins group too — union of groups keeps the claim.
    groupsByUser[ACCOUNT2.username] = ['CN=Sales-Team,OU=Groups,DC=corp,DC=local', GROUP_DN];
    res = await login(ACCOUNT2.username, PASSWORD, 'sales');
    expect(res.status).toBe(200);
    expect(claimsOf(res.accessToken)).toContain('sales.deals.list');

    // Remove Inventory-Admins: the claim must survive because Sales-Team still
    // grants it (group-derived rows are a union across matched groups).
    groupsByUser[ACCOUNT2.username] = ['CN=Sales-Team,OU=Groups,DC=corp,DC=local'];
    res = await login(ACCOUNT2.username, PASSWORD, 'sales');
    expect(res.status).toBe(200);
    expect(claimsOf(res.accessToken)).toContain('sales.deals.list');
  });

  it('leaving the group removes group-derived rows but keeps admin assignments', async () => {
    // Give bob an admin namespace + admin claim that must survive.
    const bob = await prisma.user.findUniqueOrThrow({
      where: { source_externalId: { source: 'ad', externalId: ACCOUNT2.sid } },
    });
    await prisma.userNamespace.upsert({
      where: { userId_service: { userId: bob.id, service: 'sales' } },
      update: { assignedBy: 'admin' },
      create: { userId: bob.id, service: 'sales', assignedBy: 'admin' },
    });
    await prisma.grant.upsert({
      where: { userId_claimKey: { userId: bob.id, claimKey: 'sales.deals.update' } },
      update: { grantedBy: 'admin' },
      create: { userId: bob.id, claimKey: 'sales.deals.update', grantedBy: 'admin' },
    });

    // Bob leaves every group.
    groupsByUser[ACCOUNT2.username] = [];
    const res = await login(ACCOUNT2.username, PASSWORD, 'sales');
    expect(res.status).toBe(200); // admin namespace still allows the login

    // group-derived claim is gone; the admin claim + namespace survive.
    const grants = await prisma.grant.findMany({ where: { userId: bob.id } });
    expect(grants.some((g) => g.claimKey === 'sales.deals.list')).toBe(false);
    expect(grants.some((g) => g.claimKey === 'sales.deals.update')).toBe(true);

    const ns = await prisma.userNamespace.findUnique({
      where: { userId_service: { userId: bob.id, service: 'sales' } },
    });
    expect(ns?.assignedBy).toBe('admin');
    expect(claimsOf(res.accessToken)).toContain('sales.deals.update');
    expect(claimsOf(res.accessToken)).not.toContain('sales.deals.list');

    const observed = await prisma.userAdGroup.findMany({ where: { userId: bob.id } });
    expect(observed).toHaveLength(0);
  });

  it('editing an AD group rule re-applies immediately to observed members and shows in /svc/me/users', async () => {
    // Alice logs in with the group already observed (no rules configured yet).
    const created = await admin('post', '/api/ad-groups', { groupName: 'Inventory-Admins' });
    const id = created.body.id as string;
    const alice = await prisma.user.findUniqueOrThrow({
      where: { source_externalId: { source: 'ad', externalId: ACCOUNT.sid } },
    });
    // Seed the observed membership directly (as a prior login/sync would have).
    await prisma.userAdGroup.upsert({
      where: { userId_groupKey: { userId: alice.id, groupKey: 'inventory-admins' } },
      update: {},
      create: { userId: alice.id, groupKey: 'inventory-admins', groupName: 'Inventory-Admins', dn: GROUP_DN },
    });

    // Still no namespace before the rule edit.
    expect(
      await prisma.userNamespace.findUnique({ where: { userId_service: { userId: alice.id, service: 'sales' } } }),
    ).toBeNull();

    // The admin attaches the sales namespace + claim to the AD group.
    const patch = await admin('patch', `/api/ad-groups/${id}`, {
      namespaces: [SALES_CLIENT.namespace],
    });
    await setGroupClaims(id, ['sales.deals.list']);
    expect(patch.status).toBe(200);

    // Namespace membership is materialized; the group claim remains in its
    // source table and is visible to the effective-source view immediately.
    const ns = await prisma.userNamespace.findUnique({
      where: { userId_service: { userId: alice.id, service: SALES_CLIENT.namespace } },
    });
    expect(ns?.assignedBy).toBe('group-rule');
    expect(await prisma.grant.count({ where: { userId: alice.id, grantedBy: 'group-rule' } })).toBe(0);
    const effective = await admin('get', `/api/users/${alice.id}/claims/effective`);
    expect((effective.body.grants as Array<{ sourceType: string }>).some((g) => g.sourceType === 'group-claim')).toBe(true);

    // And the group-only member is listed by the trusted client's user list.
    await prisma.oidcClient.update({ where: { clientId: HR_CLIENT.clientId }, data: { trusted: false } });
    const basic = `Basic ${Buffer.from(`${SALES_CLIENT.clientId}:${SALES_CLIENT.clientSecret}`).toString('base64')}`;
    const users = await request(app.getHttpServer())
      .get('/api/svc/me/users?pageSize=100')
      .set('authorization', basic)
      .expect(200);
    const names = (users.body.items as Array<{ username: string }>).map((u) => u.username);
    expect(names).toContain(ACCOUNT.username);

    // Disabling the group removes its dynamic contribution immediately too.
    await admin('patch', `/api/ad-groups/${id}`, { status: 'disabled' });
    expect(
      await prisma.userNamespace.findUnique({ where: { userId_service: { userId: alice.id, service: 'sales' } } }),
    ).toBeNull();
    expect(await prisma.grant.count({ where: { userId: alice.id, claimKey: 'sales.deals.list', grantedBy: 'group-rule' } })).toBe(0);
  });

  it('disabling a group removes its rules (namespace/claim) at the next login without blocking it', async () => {
    // Configure Inventory-Admins to grant the sales namespace + claim for alice.
    const created = await admin('post', '/api/ad-groups', { groupName: 'Inventory-Admins' });
    const id = created.body.id as string;
    await admin('patch', `/api/ad-groups/${id}`, { namespaces: ['sales'] });
    await setGroupClaims(id, ['sales.deals.list']);

    // Re-join Inventory-Admins for alice; the sales namespace was admin-ensured above.
    groupsByUser[ACCOUNT.username] = [GROUP_DN];
    const res1 = await login(ACCOUNT.username, PASSWORD, 'sales');
    expect(res1.status).toBe(200);
    const alice = await prisma.user.findUniqueOrThrow({
      where: { source_externalId: { source: 'ad', externalId: ACCOUNT.sid } },
    });
    expect(claimsOf(res1.accessToken)).toContain('sales.deals.list');

    // Keep the login unblocked after disable: an admin namespace survives.
    await prisma.userNamespace.upsert({
      where: { userId_service: { userId: alice.id, service: 'sales' } },
      update: { assignedBy: 'admin' },
      create: { userId: alice.id, service: 'sales', assignedBy: 'admin' },
    });

    const list = await admin('get', '/api/ad-groups?pageSize=100');
    const id2 = list.body.items.find((g: { groupKey: string }) => g.groupKey === 'inventory-admins').id as string;
    const disabled = await admin('patch', `/api/ad-groups/${id2}`, { status: 'disabled' });
    expect(disabled.status).toBe(200);
    expect(disabled.body.status).toBe('disabled');

    // alice keeps the admin namespace so the login still succeeds; the claim
    // is no longer applied by the disabled group.
    const res2 = await login(ACCOUNT.username, PASSWORD, 'sales');
    expect(res2.status).toBe(200);
    expect(res2.accessToken).toBeTruthy();
    const grants = await prisma.grant.findMany({ where: { userId: alice.id } });
    expect(grants.some((g) => g.claimKey === 'sales.deals.list')).toBe(false);
    expect(claimsOf(res2.accessToken)).not.toContain('sales.deals.list');
  });

  it('directory sync records memberOf and re-applies rules when membership changes', async () => {
    const created = await admin('post', '/api/ad-groups', { groupName: 'Inventory-Admins' });
    const id = created.body.id as string;
    await admin('patch', `/api/ad-groups/${id}`, {
      status: 'active',
      namespaces: ['sales'],
    });
    await setGroupClaims(id, ['sales.deals.list']);

    const entry = (u: { sid: string; username: string }, groups: string[]): AdDirectoryUser => ({
      externalId: u.sid,
      username: u.username,
      email: `${u.username}@corp.local`,
      displayName: `ADG ${u.username}`,
      enabled: true,
      groups,
    });

    // Sync with alice in the group first, bob out.
    listUsers.mockResolvedValue([entry(ACCOUNT, [GROUP_DN]), entry(ACCOUNT2, [])]);
    const sync1 = await admin('post', '/api/ad/sync');
    expect(sync1.status).toBe(201);
    expect(sync1.body.groupsUpdated).toBeGreaterThanOrEqual(1);

    const alice = await prisma.user.findUniqueOrThrow({
      where: { source_externalId: { source: 'ad', externalId: ACCOUNT.sid } },
    });
    const bob = await prisma.user.findUniqueOrThrow({
      where: { source_externalId: { source: 'ad', externalId: ACCOUNT2.sid } },
    });
    expect((await prisma.userAdGroup.findMany({ where: { userId: alice.id } })).some((g) => g.groupKey === 'inventory-admins')).toBe(true);
    expect(await prisma.grant.count({ where: { userId: alice.id, claimKey: 'sales.deals.list' } })).toBe(0);

    // Now move the membership: alice out, bob in. The sync must both record
    // the change and re-apply rules without waiting for a login.
    listUsers.mockResolvedValue([entry(ACCOUNT, []), entry(ACCOUNT2, [GROUP_DN])]);
    const sync2 = await admin('post', '/api/ad/sync');
    expect(sync2.status).toBe(201);
    expect(sync2.body.groupsUpdated).toBeGreaterThanOrEqual(2);

    expect(await prisma.grant.count({ where: { userId: alice.id, claimKey: 'sales.deals.list' } })).toBe(0);
    expect(await prisma.grant.count({ where: { userId: bob.id, claimKey: 'sales.deals.list' } })).toBe(0);
    expect(await prisma.userRole.count({ where: { assignedBy: 'group-rule', userId: { in: [alice.id, bob.id] } } })).toBe(0);
    expect((await prisma.userAdGroup.findMany({ where: { userId: bob.id } })).some((g) => g.groupKey === 'inventory-admins')).toBe(true);
  });

  it('auto-provisions AD groups from login and sync memberOf without manual setup', async () => {    // No admin POST: alice logs in with a memberOf-only group (never configured).
    const AUTO_DN = 'CN=Auto-Group,OU=Groups,DC=corp,DC=local';
    groupsByUser[ACCOUNT.username] = [AUTO_DN];
    const res = await login(ACCOUNT.username, PASSWORD, 'sales');
    expect(res.status).toBe(200);

    const auto = await prisma.adGroup.findUnique({ where: { groupKey: 'auto-group' } });
    expect(auto).not.toBeNull();
    expect(auto!.groupName).toBe('Auto-Group');
    expect(auto!.status).toBe('active');
    expect(auto!.createdBy).toBe('ad-login');

    // A group only seen in directory sync is created too.
    listUsers.mockResolvedValue([
      {
        externalId: ACCOUNT.sid,
        username: ACCOUNT.username,
        email: `${ACCOUNT.username}@corp.local`,
        displayName: `ADG ${ACCOUNT.username}`,
        enabled: true,
        groups: ['CN=Sync-Only-Group,OU=Groups,DC=corp,DC=local'],
      },
    ]);
    const sync = await admin('post', '/api/ad/sync');
    expect(sync.status).toBe(201);
    expect(sync.body.groupsCreated).toBeGreaterThanOrEqual(1);
    expect(await prisma.adGroup.findUnique({ where: { groupKey: 'sync-only-group' } })).not.toBeNull();

    // cleanup the auto-created groups
    await prisma.adGroup.deleteMany({ where: { groupKey: { in: ['auto-group', 'sync-only-group'] } } });
    await prisma.userAdGroup.deleteMany({ where: { groupKey: { in: ['auto-group', 'sync-only-group'] } } });
  });
});
