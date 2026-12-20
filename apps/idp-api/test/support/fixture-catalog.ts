import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';

/**
 * Ensure the demo claim keys exist in the catalog for e2e suites.
 *
 * The seed no longer writes catalog entries (clients declare their own
 * catalogs over the broker now — see apps/hr-portal-next's publish button).
 * But the suites log in through hr-portal/sales-portal and assert on
 * hr.employees.* / sales.deals.* / reports.dashboard.* claims end-to-end:
 * mint-time catalog validation would reject those grants as
 * 'not in the catalog' without these rows.
 *
 * Mirrors what a real client's catalog sync produces (source 'admin' here —
 * same as the console's manual registration — so a later broker sync from a
 * demo client can never retire these rows out from under a running suite).
 *
 * Idempotent upserts (never deletes): suites run sequentially against the
 * shared IdP database, so one suite's cleanup must not strip another's.
 */
export const E2E_CATALOG: Array<{ key: string; title: string }> = [
  { key: 'sales.deals.list', title: 'View deals' },
  { key: 'sales.deals.update', title: 'Update deals' },
  { key: 'sales.deals.close', title: 'Close deals' },
  { key: 'reports.dashboard.view', title: 'View reports dashboard' },
  { key: 'hr.employees.list', title: 'View employee directory' },
  { key: 'hr.employees.update', title: 'Update employee records' },
];

export async function ensureFixtureCatalog(prisma: PrismaProvider): Promise<void> {
  for (const { key, title } of E2E_CATALOG) {
    const [service, controller, action] = key.split('.');
    await prisma.claimCatalogEntry.upsert({
      where: { key },
      update: {},
      create: {
        key,
        service,
        controller: controller!,
        action: action!,
        title,
        status: 'approved',
        source: 'admin',
        registeredBy: 'e2e-fixture',
        registeredAt: new Date(),
      },
    });
  }
}
