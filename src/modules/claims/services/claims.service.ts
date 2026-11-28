import { Injectable } from '@nestjs/common';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';
import { ClaimsServiceContract } from '../contracts/claims-service.contract.js';
import { isValidClaimKey, parseClaimKey } from '#common/utils/claims.js';

/**
 * Central authorization logic (docs/04):
 * - Grants are stored RAW ('inventory' | 'inventory.products' | 'inventory.products.delete')
 * - JWT claims = the user's grants whose namespace matches the token's resource
 * - The client-side guard does dot-boundary prefix matching (hasClaim in the SDK)
 */
@Injectable()
export class ClaimsService extends ClaimsServiceContract {
  constructor(private readonly prisma: PrismaProvider) {
    super();
  }

  async claimsGetForUser(userId: string, namespace: string): Promise<string[]> {
    const grants = await this.prisma.grant.findMany({ where: { userId }, select: { claimKey: true } });
    // Only claims inside the requesting service's namespace travel in its token.
    return grants
      .map((g) => g.claimKey)
      .filter((key) => key === namespace || key.startsWith(`${namespace}.`));
  }

  async claimsListForUser(userId: string): Promise<string[]> {
    const grants = await this.prisma.grant.findMany({ where: { userId }, select: { claimKey: true } });
    return grants.map((g) => g.claimKey);
  }

  async claimGrant(userId: string, claimKey: string, grantedBy: string, reason?: string): Promise<void> {
    if (!isValidClaimKey(claimKey)) {
      throw new Error(`invalid claim key '${claimKey}'`);
    }

    const parsed = parseClaimKey(claimKey)!;

    // Full-key grants must reference an APPROVED catalog entry (docs/08:
    // typos may not become security holes). Service/controller-level grants
    // must reference a known service/controller in the catalog.
    if (parsed.action) {
      const entry = await this.prisma.claimCatalogEntry.findUnique({ where: { key: claimKey } });
      if (!entry || entry.status !== 'approved') {
        throw new Error(`claim '${claimKey}' is not in the approved catalog`);
      }
    } else if (parsed.controller) {
      const exists = await this.prisma.claimCatalogEntry.findFirst({
        where: { service: parsed.service, controller: parsed.controller },
      });
      if (!exists) throw new Error(`controller '${claimKey}' is not in the catalog`);
    } else {
      const exists = await this.prisma.claimCatalogEntry.findFirst({ where: { service: parsed.service } });
      if (!exists) throw new Error(`service '${parsed.service}' is not in the catalog`);
    }

    await this.prisma.grant.upsert({
      where: { userId_claimKey: { userId, claimKey } },
      update: { grantedBy, reason },
      create: { userId, claimKey, grantedBy, reason },
    });
  }

  async claimRevoke(userId: string, claimKey: string): Promise<void> {
    await this.prisma.grant.deleteMany({ where: { userId, claimKey } });
  }

  async claimCatalogGetTree(): Promise<
    Array<{ service: string; controllers: Array<{ controller: string; actions: string[] }> }>
  > {
    const entries = await this.prisma.claimCatalogEntry.findMany({
      where: { status: 'approved' },
      orderBy: [{ service: 'asc' }, { controller: 'asc' }, { action: 'asc' }],
    });

    const services = new Map<string, Map<string, string[]>>();
    for (const e of entries) {
      let controllers = services.get(e.service);
      if (!controllers) {
        controllers = new Map();
        services.set(e.service, controllers);
      }
      let actions = controllers.get(e.controller);
      if (!actions) {
        actions = [];
        controllers.set(e.controller, actions);
      }
      actions.push(e.action);
    }

    return [...services.entries()].map(([service, controllers]) => ({
      service,
      controllers: [...controllers.entries()].map(([controller, actions]) => ({ controller, actions })),
    }));
  }

  async claimCatalogUpsert(entries: Array<{ key: string; title?: string }>): Promise<void> {
    for (const { key, title } of entries) {
      const parsed = parseClaimKey(key);
      if (!parsed?.action) continue; // only full keys form catalog leaves

      await this.prisma.claimCatalogEntry.upsert({
        where: { key },
        update: { title, syncedAt: new Date() },
        create: {
          key,
          service: parsed.service,
          controller: parsed.controller!,
          action: parsed.action,
          title,
          status: 'approved', // seeded entries are trusted; broker entries land 'pending' (Phase 2)
        },
      });
    }
  }
}
