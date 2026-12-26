// seed.ts — dev seed (docs/09). Creates the dev users used by local flows:
// a local admin row and the dev AD fixture user `jdoe`. OIDC clients and
// scopes are NOT seeded — register clients through the admin console/API
// and let services declare their own catalogs over the broker (e2e suites
// create their own fixture clients via test/support/fixture-clients.ts).
// The IdP admin is NOT seeded — it is an env-defined identity
// (IDP_ADMIN_USERNAME/_PASSWORD) validated by /api/auth/admin-token, with no
// User row in the DB.
import { PrismaMssql } from '@prisma/adapter-mssql';
import { PrismaClient } from '../src/common/infrastructure/database/generated/prisma/client.js';

const adapter = new PrismaMssql(
  process.env.DATABASE_URL ??
    'sqlserver://localhost:1433;database=idp;user=sa;password=<SET-ME>;encrypt=false;trustServerCertificate=true',
);
const prisma = new PrismaClient({ adapter });

async function seedDemoUsers() {
  const adminPassword = process.env.IDP_ADMIN_PASSWORD;
  if (!adminPassword) {
    throw new Error('IDP_ADMIN_PASSWORD must be set to seed the admin user');
  }

  // Upsert-only: an admin's later edits (password reset, status) are never
  // clobbered by a re-seed.
  await prisma.user.upsert({
    where: { username: 'admin' },
    update: {},
    create: {
      source: 'local',
      username: 'admin',
      displayName: 'Super Admin',
      status: 'active',
      localCredential: { create: { passwordHash: await hashSeedPassword(adminPassword) } },
    },
  });

  console.log('✅ demo users: admin (local)');
}

async function main() {
  try {
    await seedDemoUsers();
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
