import { ClaimValidationError } from './claim-errors.js';
import { parseClaimKey } from '#common/utils/claims.js';
import type { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';

/**
 * Shared catalog gate for every admin grant path (docs/08: typos may not
 * become security holes). Full keys must reference a catalog entry that is
 * not RETIRED — there is no approval workflow, so being in the catalog is
 * what makes a claim grantable; service/controller-level grants must
 * reference a known node.
 *
 * Used by direct grants, roles, and AD group rules so the three cannot drift.
 */
export async function assertGrantable(prisma: PrismaProvider, claimKey: string): Promise<void> {
  const parsed = parseClaimKey(claimKey);
  if (!parsed) {
    throw new ClaimValidationError(
      `invalid claim key '${claimKey}' — expected service[.controller[.action]], 1-3 lowercase dot-separated segments`,
    );
  }

  if (parsed.action) {
    const entry = await prisma.claimCatalogEntry.findUnique({ where: { key: claimKey } });
    if (entry?.status === 'retired') {
      // Distinguish the two admin-visible cases: retired (decommissioned,
      // or no longer declared by the client) vs never-registered (typo).
      throw new ClaimValidationError(
        `claim '${claimKey}' is retired — grants for it stopped at retirement (existing rows are kept for audit)`,
      );
    }
    if (!entry) {
      throw new ClaimValidationError(
        `claim '${claimKey}' is not in the catalog — no service has declared it (see /claims/catalog)`,
      );
    }
  } else if (parsed.controller) {
    const exists = await prisma.claimCatalogEntry.findFirst({
      where: { service: parsed.service, controller: parsed.controller },
    });
    if (!exists) throw new ClaimValidationError(`controller '${claimKey}' is not in the catalog`);
  } else {
    const exists = await prisma.claimCatalogEntry.findFirst({ where: { service: parsed.service } });
    if (!exists) throw new ClaimValidationError(`service '${parsed.service}' is not in the catalog`);
  }
}

/** The single namespace a set of claim keys must share (roles). Throws when
 *  keys span namespaces — the single-namespace constraint enforced at create
 *  AND at every membership edit. */
export function roleNamespaceOf(claimKeys: string[]): string {
  const namespaces = [...new Set(claimKeys.map((k) => k.split('.')[0]!))];
  if (namespaces.length > 1) {
    throw new ClaimValidationError(
      `a role may only hold claims of a single namespace — got ${namespaces.sort().join(', ')} (e.g. an hr-admin role can only have hr.* claims)`,
    );
  }
  return namespaces[0]!;
}
