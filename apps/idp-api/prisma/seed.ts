// seed.ts — dev seed (docs/09). Creates the OIDC test clients (hr-portal,
// sales-portal), their same-named scopes, demo users and namespace
// memberships. The claim catalog is deliberately NOT seeded anymore:
// catalogs are declared by the services themselves (the hr-portal dummy
// has a "publish claim catalog" button that emits iam.claims.catalog.sync
// over the broker; e2e suites ensure their own keys via
// test/support/fixture-catalog.ts). The IdP admin is NOT seeded — it is
// an env-defined identity (IDP_ADMIN_USERNAME/_PASSWORD) validated by
// /api/auth/admin-token, with no User row in the DB.
//
// Scopes: a client's own namespace is its default claim set (no admin action
// needed). A scope is the WIDENING mechanism: assign one to a client and it
// may request that scope's name to also carry the scope's services' claims.
// Assignments are M:N — a client may hold many scopes; their namespaces
// UNION when more than one is requested. The seed assigns each demo client a
// same-named scope containing its own namespace — no widening by default,
// but the plumbing is exercised.
import { PrismaMssql } from '@prisma/adapter-mssql';
import { PrismaClient } from '../src/common/infrastructure/database/generated/prisma/client.js';

const adapter = new PrismaMssql(
  process.env.DATABASE_URL ??
    'sqlserver://localhost:1433;database=idp;user=sa;password=<SET-ME>;encrypt=false;trustServerCertificate=true',
);
const prisma = new PrismaClient({ adapter });

/** Upsert a claim scope and bind it to its service namespaces (docs/06). */
async function seedScope(name: string, description: string, services: string[]) {
  const scope = await prisma.scope.upsert({
    where: { name },
    update: { description },
    create: { name, description },
  });
  for (const service of services) {
    await prisma.scopeService.upsert({
      where: { scopeId_service: { scopeId: scope.id, service } },
      update: {},
      create: { scopeId: scope.id, service },
    });
  }
  console.log(`✅ scope '${name}' (services: ${services.join(', ')})`);
  return scope;
}

/** Reconcile a client's scope MEMBERSHIPS to exactly `services` (docs/06) —
 *  widening scopes are additive over time, so stale rows from an older seed
 *  must be dropped, not just new ones added. */
async function reconcileScopeServices(scopeId: string, services: string[]) {
  await prisma.scopeService.deleteMany({
    where: { scopeId, service: { notIn: services } },
  });
}

/** Assign a scope to a client (M:N via ClientScope), idempotently. */
async function assignScope(clientId: string, scopeId: string) {
  const client = await prisma.oidcClient.findUniqueOrThrow({ where: { clientId }, select: { id: true } });
  await prisma.clientScope.upsert({
    where: { clientId_scopeId: { clientId: client.id, scopeId } },
    update: {},
    create: { clientId: client.id, scopeId },
  });
}

async function seedSalesClient() {
  const clientId = 'sales-portal';
  const clientSecret = process.env.SALES_CLIENT_SECRET ?? 'sales-secret';
  // Own-namespace scope: assigning it changes nothing by default (own
  // namespace already travels), but lets the portal exercise the request
  // path — and lets an admin grow this scope to widen sales-portal.
  const scope = await seedScope('sales', 'Sales portal claims (sales.* only)', ['sales']);
  await reconcileScopeServices(scope.id, ['sales']);

  // Upsert rather than skip-if-exists: redirect URIs drift between releases,
  // and a stale row rejects logins with invalid_redirect_uri even though this
  // seed already lists the new callback. The secret is left untouched on
  // update so a rotated one isn't clobbered by re-seeding.
  const redirectUris = JSON.stringify(['http://localhost:4200/api/auth/callback']);

  // Where the IdP returns the browser after RP-initiated logout. Without an
  // entry here the portal's logout is rejected (`post_logout_redirect_uri not
  // registered`) and the IdP session silently survives.
  const postLogoutRedirectUris = JSON.stringify(['http://localhost:4200/']);

  await prisma.oidcClient.upsert({
    where: { clientId },
    // postLogoutRedirectUris is on `update` too: RP-initiated logout validates
    // the URI against the registered list, and a row seeded before this field
    // existed would reject the portal's logout with invalid_request.
    update: { redirectUris, postLogoutRedirectUris, trusted: true },
    create: {
      clientId,
      clientName: 'Sales Portal',
      clientSecret,
      redirectUris,
      postLogoutRedirectUris,
      serviceNamespace: 'sales',
      trusted: true,
    },
  });
  await assignScope(clientId, scope.id);
  console.log(`✅ sales OIDC client: '${clientId}' (namespace: sales, scope: sales, trusted, callbacks: ${redirectUris})`);
}

/** Second demo client (docs/09 DoD: "seed data for a second demo client") —
 * proves the IdP is multi-service from the seed, not single-tenant by accident. */
async function seedHrClient() {
  const clientId = 'hr-portal';
  const clientSecret = process.env.HR_CLIENT_SECRET ?? 'hr-secret';
  // See seedSalesClient: own-namespace scope, no widening by default.
  const scope = await seedScope('hr', 'HR portal claims (hr.* only)', ['hr']);
  await reconcileScopeServices(scope.id, ['hr']);

  // two callbacks: the plain hr-portal landing route and the Next.js
  // dummy client (apps/hr-portal-next) — same client, two app shells
  const redirectUris = JSON.stringify([
    'http://localhost:4100/callback',
    'http://localhost:4100/api/auth/callback',
  ]);
  // RP-initiated logout target (see seedSalesClient for why it must exist).
  const postLogoutRedirectUris = JSON.stringify(['http://localhost:4100/']);

  // Upsert rather than skip-if-exists: redirect URIs drift between releases,
  // and a stale row rejects logins with invalid_redirect_uri even though this
  // seed already lists the new callback. The secret is left untouched on
  // update so a rotated one isn't clobbered by re-seeding.
  // brokerKey: lets the portal sign iam.claims.catalog.sync envelopes
  // (its "publish claim catalog" button). Fixed default for dev; the
  // portal reads HR_BROKER_KEY with the same default so they pair. On
  // update it is left untouched — a rotated key isn't clobbered by a
  // re-seed, matching the secret policy above.
  const brokerKey = process.env.HR_BROKER_KEY ?? 'hr-broker-key-123';

  await prisma.oidcClient.upsert({
    where: { clientId },
    update: { redirectUris, postLogoutRedirectUris },
    create: {
      clientId,
      clientName: 'HR Portal',
      clientSecret,
      redirectUris,
      postLogoutRedirectUris,
      serviceNamespace: 'hr',
      brokerKey,
    },
  });
  await assignScope(clientId, scope.id);
  console.log(`✅ hr OIDC client: '${clientId}' (namespace: hr, scope: hr, broker-enabled, callbacks: ${redirectUris})`);
}

/**
 * Namespace memberships (docs/06). Login requires the user to hold the
 * client's namespace, so the demo data needs some rows or nobody can log in
 * after this lands:
 *
 * - a local `admin` user holding hr + sales — the
 *   fixture every dev/e2e flow logs in with;
 * - `jdoe`, the dev AD fixture, holding hr + sales as well — the AD-path
 *   suites (phase4, ad-sync) log in as jdoe and the ad-sync suite's imported
 *   sync-* users authenticate against the AD stub, so THEY need rows too.
 *
 * Idempotent upserts, never deletes: un-assigning is an admin decision, the
 * seed must not fight it on re-run.
 */
async function seedNamespaceMemberships() {
  const memberships: Array<{ username: string; services: string[] }> = [
    { username: 'admin', services: ['hr', 'sales'] },
    { username: 'jdoe', services: ['hr', 'sales'] },
  ];
  for (const { username, services } of memberships) {
    const user = await prisma.user.findUnique({ where: { username } });
    if (!user) {
      console.log(`⏭ namespace memberships: user '${username}' not seeded yet — skipping (they get rows on first login via the group-rule path or by admin)`);
      continue;
    }
    for (const service of services) {
      await prisma.userNamespace.upsert({
        where: { userId_service: { userId: user.id, service } },
        update: {},
        create: { userId: user.id, service, assignedBy: 'seed' },
      });
    }
    console.log(`✅ namespace memberships: ${username} → ${services.join(', ')}`);
  }
}

async function seedDemoUsers() {
  // Local admin + dev AD jdoe rows so seedNamespaceMemberships has something
  // to attach to. Upsert-only: an admin's later edits (password reset,
  // status) are never clobbered by a re-seed.
  await prisma.user.upsert({
    where: { username: 'admin' },
    update: {},
    create: {
      source: 'local',
      username: 'admin',
      displayName: 'Seed Admin',
      status: 'active',
      localCredential: { create: { passwordHash: await hashSeedPassword('admin-password-123') } },
    },
  });
  await prisma.user.upsert({
    where: { username: 'jdoe' },
    update: {},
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
  console.log('✅ demo users: admin (local), jdoe (ad)');
}

async function main() {
  try {
    await seedDemoUsers();
    await seedSalesClient();
    await seedHrClient();
    await seedNamespaceMemberships();
  } catch (error) {
    console.error('❌ Seed failed:', error);
    process.exit(1);
  } finally {
    await prisma.$disconnect();
  }
}

void main();

/** Argon2id hash for seed credentials (same util as the app). */
async function hashSeedPassword(password: string): Promise<string> {
  const { hashPassword } = await import('../src/common/utils/password.js');
  return hashPassword(password);
}
