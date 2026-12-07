// seed.ts — Phase 1 dev seed (docs/09 Phase 0 exit criteria).
// Creates: the OIDC test clients (hr-portal, sales-portal) and the claim
// catalog the demo services publish (Phase 2 replaces this with broker
// catalog sync). The IdP admin is NOT seeded — it is an env-defined
// identity (IDP_ADMIN_USERNAME/_PASSWORD) validated by /api/auth/admin-token,
// with no User row in the DB.
//
// Scopes: each demo client gets a same-named scope bound to its service
// namespace, so its tokens carry exactly that namespace's claims.
import { PrismaBetterSqlite3 } from '@prisma/adapter-better-sqlite3';
import { PrismaClient } from '../src/common/infrastructure/database/generated/prisma/client.js';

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

async function seedSalesClient() {
  const clientId = 'sales-portal';
  const clientSecret = process.env.SALES_CLIENT_SECRET ?? 'sales-secret';
  const scope = await seedScope('sales', 'Sales portal claims (sales.* only)', ['sales']);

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
      scopeId: scope.id,
    },
  });
  await prisma.oidcClient.updateMany({ where: { clientId }, data: { scopeId: scope.id } });
  console.log(`✅ sales OIDC client: '${clientId}' (namespace: sales, scope: sales, callbacks: ${redirectUris})`);
}

/** Second demo client (docs/09 DoD: "seed data for a second demo client") —
 * proves the IdP is multi-service from the seed, not single-tenant by accident. */
async function seedHrClient() {
  const clientId = 'hr-portal';
  const clientSecret = process.env.HR_CLIENT_SECRET ?? 'hr-secret';
  const scope = await seedScope('hr', 'HR portal claims (hr.* only)', ['hr']);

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
      scopeId: scope.id,
    },
  });
  await prisma.oidcClient.updateMany({ where: { clientId }, data: { scopeId: scope.id } });
  console.log(`✅ hr OIDC client: '${clientId}' (namespace: hr, scope: hr, callbacks: ${redirectUris})`);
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

async function main() {
  try {
    await seedSalesClient();
    await seedHrClient();
    await seedCatalog();
  } catch (error) {
    console.error('❌ Seed failed:', error);
    process.exit(1);
  } finally {
    await prisma.$disconnect();
  }
}

void main();
