import { Inject, Injectable, Logger } from '@nestjs/common';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';
import { BrokerService } from '#common/infrastructure/broker/broker.service.js';
import { BROKER_IDP_KEY } from '#common/infrastructure/broker/broker.module.js';
import { ClaimsServiceContract } from '../contracts/claims-service.contract.js';
import { parseClaimKey } from '#common/utils/claims.js';
import { ClaimNotFoundError, ClaimValidationError } from './claim-errors.js';

/**
 * Central authorization logic (docs/04):
 * - Grants are stored RAW ('inventory' | 'inventory.products' | 'inventory.products.delete')
 * - JWT claims = the user's grants whose namespace matches the token's resource
 * - The client-side guard does dot-boundary prefix matching (hasClaim in the SDK)
 * - Every grant/revoke publishes iam.user.claims.updated so services flush
 *   cached profiles within seconds instead of waiting out the access-token TTL
 */
@Injectable()
export class ClaimsService extends ClaimsServiceContract {
  private readonly logger = new Logger(ClaimsService.name);

  constructor(
    private readonly prisma: PrismaProvider,
    private readonly broker: BrokerService,
    @Inject(BROKER_IDP_KEY) private readonly brokerIdpKey: string,
  ) {
    super();
  }

  private async notifyClaimsUpdated(userId: string): Promise<void> {
    await this.broker
      .publish('iam.user.claims.updated', { sub: userId }, this.brokerIdpKey)
      .catch((err) => this.logger.warn(`iam.user.claims.updated publish failed: ${err}`));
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
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { status: true } });
    if (!user) throw new ClaimNotFoundError(`unknown user '${userId}'`);
    if (user.status !== 'active') {
      throw new ClaimValidationError(`user '${userId}' is not active — grants require an active user`);
    }
    await this.assertGrantable(claimKey);

    await this.prisma.grant.upsert({
      where: { userId_claimKey: { userId, claimKey } },
      update: { grantedBy, reason },
      create: { userId, claimKey, grantedBy, reason },
    });

    await this.notifyClaimsUpdated(userId);
  }

  /**
   * Grant one claim to many users (admin bulk action on the imported
   * directory). The claim key is validated ONCE — same catalog rules as
   * claimGrant, shared through assertGrantable so the two paths cannot drift.
   * Per-user failures (unknown/disabled) are reported, not thrown, so one bad
   * id in a 500-user selection does not discard the whole batch.
   */
  async claimsBulkGrant(
    userIds: string[],
    claimKey: string,
    grantedBy: string,
    reason?: string,
  ): Promise<{ granted: number; skipped: Array<{ userId: string; reason: string }> }> {
    const unique = [...new Set(userIds.filter((id) => typeof id === 'string' && id.trim()))];
    if (unique.length === 0) throw new ClaimValidationError('userIds must not be empty');
    await this.assertGrantable(claimKey);

    const users = await this.prisma.user.findMany({
      where: { id: { in: unique } },
      select: { id: true, status: true },
    });
    const byId = new Map(users.map((u) => [u.id, u]));

    const skipped: Array<{ userId: string; reason: string }> = [];
    const granted: string[] = [];
    for (const userId of unique) {
      const user = byId.get(userId);
      if (!user) {
        skipped.push({ userId, reason: 'unknown user' });
        continue;
      }
      if (user.status !== 'active') {
        skipped.push({ userId, reason: 'user is not active' });
        continue;
      }
      await this.prisma.grant.upsert({
        where: { userId_claimKey: { userId, claimKey } },
        update: { grantedBy, reason },
        create: { userId, claimKey, grantedBy, reason },
      });
      granted.push(userId);
    }

    // One publish per affected user — services flush the right profiles only.
    await Promise.all(granted.map((userId) => this.notifyClaimsUpdated(userId)));

    return { granted: granted.length, skipped };
  }

  /**
   * Catalog gate shared by every admin grant path (docs/08: typos may not
   * become security holes). Full keys must reference an APPROVED entry;
   * service/controller-level grants must reference a known node.
   */
  private async assertGrantable(claimKey: string): Promise<void> {
    const parsed = parseClaimKey(claimKey);
    if (!parsed) {
      throw new ClaimValidationError(
        `invalid claim key '${claimKey}' — expected service[.controller[.action]], 1-3 lowercase dot-separated segments`,
      );
    }

    if (parsed.action) {
      const entry = await this.prisma.claimCatalogEntry.findUnique({ where: { key: claimKey } });
      if (entry?.status === 'retired') {
        // Distinguish the two admin-visible cases: retired (deliberate
        // decommission) vs never-registered (typo / pending sync).
        throw new ClaimValidationError(
          `claim '${claimKey}' is retired — grants for it stopped at retirement (existing rows are kept for audit)`,
        );
      }
      if (!entry || entry.status !== 'approved') {
        throw new ClaimValidationError(
          `claim '${claimKey}' is not in the approved catalog — register or approve it first (see /claims/catalog)`,
        );
      }
    } else if (parsed.controller) {
      const exists = await this.prisma.claimCatalogEntry.findFirst({
        where: { service: parsed.service, controller: parsed.controller },
      });
      if (!exists) throw new ClaimValidationError(`controller '${claimKey}' is not in the catalog`);
    } else {
      const exists = await this.prisma.claimCatalogEntry.findFirst({ where: { service: parsed.service } });
      if (!exists) throw new ClaimValidationError(`service '${parsed.service}' is not in the catalog`);
    }
  }

  async claimRevoke(userId: string, claimKey: string): Promise<void> {
    await this.prisma.grant.deleteMany({ where: { userId, claimKey } });
    await this.notifyClaimsUpdated(userId);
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
    if (entries.length === 0) throw new ClaimValidationError('entries must not be empty');
    const skipped: string[] = [];
    for (const { key, title } of entries) {
      const parsed = parseClaimKey(key);
      // only full keys form catalog leaves; short/invalid ones are REPORTED
      // (they used to be skipped silently — a typo'd seed entry just vanished)
      if (!parsed?.action) {
        skipped.push(key);
        continue;
      }

      await this.prisma.claimCatalogEntry.upsert({
        where: { key },
        update: { title, syncedAt: new Date() },
        create: {
          key,
          service: parsed.service,
          controller: parsed.controller!,
          action: parsed.action,
          title,
          status: 'approved', // seeded entries are trusted; broker entries land 'pending' (claimsCatalogSync)
        },
      });
    }
    if (skipped.length > 0) {
      throw new ClaimValidationError(
        `catalog leaves must be FULL keys (service.controller.action) — skipped: ${skipped.join(', ')}`,
      );
    }
  }

  async claimsCatalogSync(
    service: string,
    entries: Array<{ key: string; title?: string }>,
  ): Promise<{ created: number; refreshed: number }> {
    let created = 0;
    let refreshed = 0;
    for (const { key, title } of entries) {
      const parsed = parseClaimKey(key);
      if (!parsed?.action) continue; // catalog leaves are full keys
      if (parsed.service !== service) continue; // namespace ownership (rule 1, re-checked here)

      const existing = await this.prisma.claimCatalogEntry.findUnique({ where: { key } });
      if (existing) {
        // Known key: refresh title/sync timestamp, keep status as-is (an
        // approved entry stays approved; a retired one stays retired —
        // services cannot self-approve, only admins flip status).
        await this.prisma.claimCatalogEntry.update({
          where: { key },
          data: { title, syncedAt: new Date() },
        });
        refreshed++;
      } else {
        // New key: PENDING until an admin approves (broker rule 3).
        await this.prisma.claimCatalogEntry.create({
          data: {
            key,
            service: parsed.service,
            controller: parsed.controller!,
            action: parsed.action,
            title,
            status: 'pending',
          },
        });
        created++;
      }
    }
    return { created, refreshed };
  }

  async claimsBrokerGrant(
    service: string,
    sub: string,
    claimKeys: string[],
    grantedBy: string,
    reason?: string,
  ): Promise<void> {
    const user = await this.prisma.user.findUnique({ where: { id: sub } });
    if (!user) throw new ClaimNotFoundError(`unknown user '${sub}'`);
    if (user.status !== 'active') throw new ClaimValidationError(`user '${sub}' is not active`);

    // Namespace ownership + catalog validity: every key must be inside the
    // publisher's namespace. Full keys must reference an approved catalog
    // entry (docs/08: typos may not become security holes); service- and
    // controller-level keys are namespace grants — valid without a catalog
    // row, same as admin-granted ones (docs/04 grants are raw at any depth).
    for (const claimKey of claimKeys) {
      const parsed = parseClaimKey(claimKey);
      const isNamespaceGrant = /^[a-z0-9][a-z0-9_-]*$/.test(claimKey); // 1 segment = service level
      if (!parsed && !isNamespaceGrant) throw new ClaimValidationError(`invalid claim key '${claimKey}'`);
      const service2 = parsed?.service ?? claimKey;
      if (service2 !== service) {
        throw new ClaimValidationError(`'${service}' may not grant '${claimKey}' (outside its namespace)`);
      }
      if (parsed?.action) {
        const entry = await this.prisma.claimCatalogEntry.findUnique({ where: { key: claimKey } });
        if (!entry || entry.status !== 'approved') {
          throw new ClaimValidationError(`claim '${claimKey}' is not in the approved catalog`);
        }
      }
    }

    for (const claimKey of claimKeys) {
      await this.prisma.grant.upsert({
        where: { userId_claimKey: { userId: sub, claimKey } },
        update: { grantedBy: `svc:${service}`, reason },
        create: { userId: sub, claimKey, grantedBy: `svc:${service}`, reason },
      });
    }

    // Services granted claims → their profile caches must flush (docs/04).
    await this.notifyClaimsUpdated(sub);
  }

  async claimCatalogListPending() {
    return this.prisma.claimCatalogEntry.findMany({
      where: { status: 'pending' },
      orderBy: [{ service: 'asc' }, { controller: 'asc' }, { action: 'asc' }],
      select: {
        key: true,
        service: true,
        controller: true,
        action: true,
        title: true,
        syncedAt: true,
      },
    });
  }

  async claimCatalogSetStatus(key: string, status: 'approved' | 'retired', approvedBy: string): Promise<void> {
    const entry = await this.prisma.claimCatalogEntry.findUnique({ where: { key } });
    if (!entry) throw new ClaimNotFoundError(`catalog entry '${key}' not found`);

    // An admin can approve pending entries, retire approved ones (services
    // stop being grantable / disappear from the tree), or un-retire. Retiring
    // a pending entry is the "reject" path — same row, terminal state.
    await this.prisma.claimCatalogEntry.update({
      where: { key },
      data: {
        status,
        approvedBy: status === 'approved' ? approvedBy : entry.approvedBy,
        approvedAt: status === 'approved' ? new Date() : entry.approvedAt,
      },
    });

    // Users holding grants for a just-retired claim keep their rows (audit
    // trail), but claimGrant re-checks the catalog — the key stops being
    // grantable; existing tokens age out with their TTL (docs/04).
  }
}
