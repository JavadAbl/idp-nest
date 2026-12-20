import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';

/**
 * Ensure an e2e login fixture holds the namespaces its suite logs in
 * against. The namespace login gate (docs/06) rejects any interaction whose
 * user is not a member of the client's namespace, so every suite that
 * creates a local login user must also give that user the right
 * memberships — same as an admin assigning namespaces in the console.
 *
 * Idempotent upserts (never deletes): suites run sequentially against the
 * shared IdP database, so one suite's cleanup must not strip another's.
 */
export async function ensureFixtureNamespaces(
  prisma: PrismaProvider,
  username: string,
  services: string[],
): Promise<void> {
  const user = await prisma.user.findUnique({ where: { username } });
  if (!user) throw new Error(`fixture '${username}' not found — create the user first`);
  for (const service of services) {
    await prisma.userNamespace.upsert({
      where: { userId_service: { userId: user.id, service } },
      update: {},
      create: { userId: user.id, service, assignedBy: 'e2e-fixture' },
    });
  }
}
