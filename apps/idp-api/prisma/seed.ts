// seed.ts — Phase 1 dev seed (docs/09 Phase 0 exit criteria).
// Creates: bootstrap admin (local), the OIDC test clients (hr-portal,
// sales-portal, admin-console), and the claim catalog the demo services
// publish (Phase 2 replaces this with broker catalog sync).
import { PrismaBetterSqlite3 } from '@prisma/adapter-better-sqlite3';
import { PrismaClient } from '../src/common/infrastructure/database/generated/prisma/client.js';
import * as argon2 from 'argon2';

const adapter = new PrismaBetterSqlite3({ url: process.env.DATABASE_URL ?? 'file:./dev.db' });
const prisma = new PrismaClient({ adapter });

const DEMO_CATALOG = [
  { key: 'sales.deals.list', title: 'View deals' },
  { key: 'sales.deals.update', title: 'Update deals' },
  { key: 'sales.deals.close', title: 'Close deals' },
  { key: 'reports.dashboard.view', title: 'View reports dashboard' },
  { key: 'hr.employees.list', title: 'View employee directory' },
  { key: 'hr.employees.update', title: 'Update employee records' },
];

async function seedAdmin() {
  const username = process.env.IDP_ADMIN_USERNAME ?? 'admin';
  const password = process.env.IDP_ADMIN_PASSWORD ?? 'admin';

  const existing = await prisma.user.findUnique({ where: { username } });
  if (existing) {
    console.log(`✅ admin '${username}' already exists (id: ${existing.id})`);
    return existing;
  }

  const admin = await prisma.user.create({
    data: {
      source: 'local',
      username,
      displayName: 'IdP Admin',
      status: 'active',
      localCredential: { create: { passwordHash: await argon2.hash(password), mustChangePw: false } },
    },
  });
  console.log(`✅ bootstrap admin created: '${username}' / '${password}' (id: ${admin.id})`);
  return admin;
}

async function seedSalesClient() {
  const clientId = 'sales-portal';
  const clientSecret = process.env.SALES_CLIENT_SECRET ?? 'sales-secret';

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
    update: { redirectUris, postLogoutRedirectUris },
    create: {
      clientId,
      clientName: 'Sales Portal',
      clientSecret,
      redirectUris,
      postLogoutRedirectUris,
      serviceNamespace: 'sales',
    },
  });
  console.log(`✅ sales OIDC client: '${clientId}' (namespace: sales, callbacks: ${redirectUris})`);
}

/** Admin console OIDC client (docs/10 Phase 2: console login via the code
 * flow). Confidential client — the secret stays server-side; the SPA only
 * ever holds { code, verifier } and calls POST /api/auth/exchange. */
async function seedAdminConsoleClient() {
  const clientId = 'admin-console';
  const clientSecret = process.env.ADMIN_CONSOLE_CLIENT_SECRET ?? 'admin-console-secret';

  const existing = await prisma.oidcClient.findUnique({ where: { clientId } });
  if (existing) {
    console.log(`✅ admin-console client already exists`);
    return;
  }

  await prisma.oidcClient.create({
    data: {
      clientId,
      clientName: 'IdP Admin Console',
      clientSecret,
      redirectUris: JSON.stringify(['http://localhost:5173/callback']),
      postLogoutRedirectUris: JSON.stringify(['http://localhost:5173/']),
      serviceNamespace: 'idp',
    },
  });
  console.log(`✅ admin-console OIDC client: '${clientId}' (namespace: idp — idp.admin.* claims)`);
}

/** Second demo client (docs/09 DoD: "seed data for a second demo client") —
 * proves the IdP is multi-service from the seed, not single-tenant by accident. */
async function seedHrClient() {
  const clientId = 'hr-portal';
  const clientSecret = process.env.HR_CLIENT_SECRET ?? 'hr-secret';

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
    },
  });
  console.log(`✅ hr OIDC client: '${clientId}' (namespace: hr, callbacks: ${redirectUris})`);
}

async function seedCatalog() {
  for (const entry of DEMO_CATALOG) {
    const [service, controller, action] = entry.key.split('.');
    await prisma.claimCatalogEntry.upsert({
      where: { key: entry.key },
      // The seed OWNS these keys: mark them 'seed' on refresh too, otherwise a
      // row first created by a client's sync (source 'broker') would stay
      // client-owned and reconciliation could retire a seeded claim.
      update: { title: entry.title, syncedAt: new Date(), status: 'approved', source: 'seed' },
      create: {
        key: entry.key,
        service,
        controller,
        action,
        title: entry.title,
        status: 'approved',
        // Seeded rows are not client-declared: a client's reconciliation may
        // never retire them (it only owns source='broker' rows).
        source: 'seed',
        registeredBy: 'seed',
        registeredAt: new Date(),
      },
    });
  }
  console.log(`✅ claim catalog seeded: ${DEMO_CATALOG.length} entries`);
}

async function seedGrants(adminId: string) {
  // The admin gets the full sales namespace (service-level grant).
  await prisma.grant.upsert({
    where: { userId_claimKey: { userId: adminId, claimKey: 'sales' } },
    update: {},
    create: { userId: adminId, claimKey: 'sales', grantedBy: 'seed' },
  });
  console.log(`✅ admin granted 'sales' (service level)`);

  // Full admin surface for the IdP's own guarded API (Phase 2 AdminGuard).
  await prisma.grant.upsert({
    where: { userId_claimKey: { userId: adminId, claimKey: 'idp.admin' } },
    update: {},
    create: { userId: adminId, claimKey: 'idp.admin', grantedBy: 'seed' },
  });
  console.log(`✅ admin granted 'idp.admin' (admin API surface)`);
}

async function main() {
  try {
    const admin = await seedAdmin();
    await seedSalesClient();
    await seedHrClient();
    await seedAdminConsoleClient();
    await seedCatalog();
    await seedGrants(admin.id);
  } catch (error) {
    console.error('❌ Seed failed:', error);
    process.exit(1);
  } finally {
    await prisma.$disconnect();
  }
}

void main();
