import { Inject, Injectable, Logger } from '@nestjs/common';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';
import { BrokerService } from '#common/infrastructure/broker/broker.service.js';
import { BROKER_IDP_KEY } from '#common/infrastructure/broker/broker.module.js';
import { parseClaimKey } from '#common/utils/claims.js';
import { buildFindManyArgs } from '#common/utils/prisma-util.js';
import { GetManyQueryType } from '#common/dto/request/get-many-query.js';
import { ClaimNotFoundError, ClaimValidationError } from './claim-errors.js';

/**
 * User ↔ namespace membership (docs/06).
 *
 * A user holds zero or many service namespaces. Membership gates:
 * - LOGIN: only a member of the client's serviceNamespace may complete an
 *   interaction with that client (checked in the interaction controller
 *   for both the form submit and the silent SSO path).
 * - CLAIMS: a claim may only be granted to a member of its namespace, and
 *   token minting only ever carries claims in namespaces the user still
 *   holds — so removing a namespace is a hard revoke that needs no grant
 *   bookkeeping (rows survive for audit; they simply stop traveling).
 *
 * The service also owns the broker fan-out on membership change: services
 * must flush cached profiles the moment a namespace is dropped, not when
 * the next access token happens to be minted.
 */
@Injectable()
export class NamespaceService {
  private readonly logger = new Logger(NamespaceService.name);

  constructor(
    private readonly prisma: PrismaProvider,
    private readonly broker: BrokerService,
    @Inject(BROKER_IDP_KEY) private readonly brokerIdpKey: string,
  ) {}

  /** The namespaces a user currently holds (raw service strings). */
  async namespacesOf(userId: string): Promise<Set<string>> {
    const rows = await this.prisma.userNamespace.findMany({ where: { userId }, select: { service: true } });
    return new Set(rows.map((r) => r.service));
  }

  /** The namespaces a user holds with status === 'active'. */
  async activeNamespacesOf(userId: string): Promise<Set<string>> {
    const rows = await this.prisma.userNamespace.findMany({
      where: { userId, status: 'active' },
      select: { service: true },
    });
    return new Set(rows.map((r) => r.service));
  }

  /** Does `userId` hold `namespace`? */
  async isMember(userId: string, namespace: string): Promise<boolean> {
    const row = await this.prisma.userNamespace.findUnique({
      where: { userId_service: { userId, service: namespace } },
    });
    return row !== null;
  }

  /** Does `userId` have an ACTIVE `namespace` membership? */
  async isActiveMember(userId: string, namespace: string): Promise<boolean> {
    const row = await this.prisma.userNamespace.findUnique({
      where: { userId_service: { userId, service: namespace } },
      select: { status: true },
    });
    return row?.status === 'active';
  }

  /** The membership row + status for a user/namespace (null when not a member). */
  async membershipStatus(
    userId: string,
    namespace: string,
  ): Promise<{ status: string; statusUpdatedBy: string | null; statusUpdatedAt: Date | null } | null> {
    const row = await this.prisma.userNamespace.findUnique({
      where: { userId_service: { userId, service: namespace } },
      select: { status: true, statusUpdatedBy: true, statusUpdatedAt: true },
    });
    return row;
  }

  /**
   * Set a user's status inside ONE namespace (per-namespace activation).
   * Membership must already exist; callers that need no-existence-oracle
   * semantics map a missing row to the same response as an unknown user.
   * Publishes iam.user.claims.updated when the status actually changes so
   * services flush cached profiles immediately.
   */
  async setNamespaceStatus(
    userId: string,
    namespace: string,
    status: 'active' | 'disabled',
    actor: string,
  ): Promise<void> {
    const row = await this.prisma.userNamespace.findUnique({
      where: { userId_service: { userId, service: namespace } },
      select: { id: true, status: true },
    });
    if (!row) {
      throw new ClaimNotFoundError(`user '${userId}' is not related to this service (no '${namespace}' membership)`);
    }
    if (row.status === status) return;
    await this.prisma.userNamespace.update({
      where: { id: row.id },
      data: { status, statusUpdatedBy: actor, statusUpdatedAt: new Date() },
    });
    // Both disable and re-enable change which claims can travel for this
    // namespace, so services must flush cached profiles either way.
    await this.notifyClaimsUpdated(userId);
  }

  /** Bulk helper for the admin "all namespaces" convenience action. */
  async setNamespaceStatuses(
    userId: string,
    status: 'active' | 'disabled',
    services: string[],
    actor: string,
  ): Promise<{ updated: string[]; unchanged: string[] }> {
    const wanted = [...new Set(services)];
    if (wanted.length === 0) return { updated: [], unchanged: [] };
    const rows = await this.prisma.userNamespace.findMany({
      where: { userId, service: { in: wanted } },
      select: { id: true, service: true, status: true },
    });
    const byService = new Map(rows.map((r) => [r.service, r]));
    const missing = wanted.filter((s) => !byService.has(s));
    if (missing.length > 0) {
      throw new ClaimNotFoundError(`user '${userId}' does not hold namespace(s): ${missing.join(', ')}`);
    }
    const updated: string[] = [];
    const unchanged: string[] = [];
    for (const service of wanted) {
      const row = byService.get(service)!;
      if (row.status === status) {
        unchanged.push(service);
        continue;
      }
      await this.prisma.userNamespace.update({
        where: { id: row.id },
        data: { status, statusUpdatedBy: actor, statusUpdatedAt: new Date() },
      });
      updated.push(service);
    }
    if (updated.length > 0) await this.notifyClaimsUpdated(userId);
    return { updated, unchanged };
  }

  private async notifyClaimsUpdated(userId: string): Promise<void> {
    await this.broker
      .publish('iam.user.claims.updated', { sub: userId }, this.brokerIdpKey)
      .catch((err) => this.logger.warn(`iam.user.claims.updated publish failed: ${err}`));
  }

  /**
   * Replace a user's namespace list with exactly `services` (deduped,
   * unknown namespaces rejected so a typo cannot silently strand a user).
   * Returns the added/removed services so callers can explain the change.
   */
  async setNamespaces(
    userId: string,
    services: string[],
    assignedBy: string,
  ): Promise<{ added: string[]; removed: string[]; kept: string[] }> {
    const wanted = [...new Set(services.map((s) => s.trim()).filter(Boolean))];
    if (wanted.length !== services.filter((s) => typeof s === 'string' && s.trim()).length) {
      throw new Error('namespaces must be non-empty strings');
    }

    // Every namespace must exist as a registered client's namespace. The
    // client table — not a free text field — is the authority on what a
    // namespace IS (mirrors ScopeService rows mirroring client namespaces).
    await assertKnownNamespaces(this.prisma, wanted);

    const current = await this.namespacesOf(userId);
    const added = wanted.filter((s) => !current.has(s));
    const removed = [...current].filter((s) => !wanted.includes(s));
    const kept = wanted.filter((s) => current.has(s));

    if (added.length > 0) {
      // createMany's skipDuplicates is typed as never on this generated
      // client — create per row is fine at admin-action scale.
      await Promise.all(
        added.map((service) =>
          this.prisma.userNamespace.create({
            data: { userId, service, assignedBy, status: 'active' },
          }).catch((err) => {
            if (String(err).includes('Unique constraint')) return undefined;
            throw err;
          }),
        ),
      );
    }
    if (removed.length > 0) {
      await this.prisma.userNamespace.deleteMany({
        where: { userId, service: { in: removed } },
      });
    }

    // Membership changed ⇒ profiles cached in services are stale. Publish
    // the same event a grant change publishes so every service flushes now.
    if (added.length > 0 || removed.length > 0) {
      await this.broker
        .publish('iam.user.claims.updated', { sub: userId }, this.brokerIdpKey)
        .catch((err) => this.logger.warn(`iam.user.claims.updated publish failed: ${err}`));
    }

    return { added, removed, kept };
  }

  /**
   * The users related to a client: everyone who currently holds the client's
   * namespace. Paged, newest first — the console and the client-side REST
   * surface share this shape.
   */
  async membersOf(
    namespace: string,
    query: GetManyQueryType<'UserNamespace'>,
  ): Promise<{ items: Array<{ id: string; username: string; email: string | null; displayName: string | null; source: string; status: string; adEnabled: boolean; namespaceStatus: string; assignedAt: Date; assignedBy: string }>; totalCount: number }> {
    const args = buildFindManyArgs<'UserNamespace'>(query, {
      where: { service: namespace },
      searchableWhere: (search) => ({
        user: {
          is: {
            OR: [
              { username: { contains: search } },
              { email: { contains: search } },
              { displayName: { contains: search } },
            ],
          },
        },
      }) as never,
      sortableFields: ['userId', 'service', 'status', 'createdAt', 'assignedBy'],
      defaultSortBy: 'createdAt',
      defaultSortOrder: 'asc',
    });
    const [rows, totalCount] = await Promise.all([
      this.prisma.userNamespace.findMany({
        ...args,
        select: {
          createdAt: true,
          assignedBy: true,
          status: true,
          user: { select: { id: true, username: true, email: true, displayName: true, source: true, status: true, adEnabled: true } },
        },
      }),
      this.prisma.userNamespace.count({ where: args.where }),
    ]);
    return {
      items: rows.map((r) => ({ ...r.user, namespaceStatus: r.status, assignedAt: r.createdAt, assignedBy: r.assignedBy })),
      totalCount,
    };
  }
}

/** Extract the leading service segment of a claim key ('hr.employees.list' → 'hr'). */
export function namespaceOfClaim(claimKey: string): string | null {
  const parsed = parseClaimKey(claimKey);
  return parsed?.service ?? null;
}

/**
 * Every namespace must exist as a registered client's namespace (docs/06):
 * the client table — not a free text field — is the authority on what a
 * namespace IS. Shared by per-user and AD-group assignment so a typo can
 * never strand either.
 */
export async function assertKnownNamespaces(prisma: PrismaProvider, services: string[]): Promise<void> {
  const known = new Set(
    (await prisma.oidcClient.findMany({ select: { serviceNamespace: true } })).map((c) => c.serviceNamespace),
  );
  const unknown = services.filter((s) => !known.has(s));
  if (unknown.length > 0) {
    throw new ClaimValidationError(`unknown namespace(s): ${unknown.join(', ')} — no registered client owns them`);
  }
}
