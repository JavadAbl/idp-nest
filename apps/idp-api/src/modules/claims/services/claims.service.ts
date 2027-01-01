import { Inject, Injectable, Logger } from '@nestjs/common';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';
import { BrokerService } from '#common/infrastructure/broker/broker.service.js';
import { BROKER_IDP_KEY } from '#common/infrastructure/broker/broker.module.js';
import {
  ClaimsServiceContract,
  type ClaimPatternReplaceResult,
  type ClaimSourceContribution,
} from '../contracts/claims-service.contract.js';
import { parseClaimKey, reduceClaims } from '#common/utils/claims.js';
import { ClaimConflictError, ClaimNotFoundError, ClaimValidationError } from './claim-errors.js';
import { normalizeClaimPattern, validateClaimPattern } from './claim-validation.js';

/**
 * Central authorization logic (docs/04):
 * - Grants are stored RAW ('inventory' | 'inventory.products' | 'inventory.products.delete')
 * - JWT claims = the user's grants whose namespace is in the token's allowed
 *   namespaces: the RESOURCE namespace (the token is aud-bound to it) ∪ the
 *   widening from EVERY claim scope the client requested AND is assigned
 *   (docs/06 — assignments are M:N, so a token requesting scopes A and B
 *   widens by A.services ∪ B.services). The default is the client's own
 *   namespace only — no admin action needed; scopes only ever WIDEN.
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

  /**
   * The service namespaces whose grants may travel in a client's token:
   * the resource namespace (what the token is FOR) plus the UNION of the
   * services of every requestedScope the client is ASSIGNED. Assigned-but-
   * unrequested scopes contribute nothing — widening is the client's choice
   * at request time (and it may request any subset of its assignments); an
   * unassigned scope never reaches here (getResourceServerInfo rejects it
   * with invalid_scope).
   */
  async allowedNamespacesFor(namespace: string, clientId: string, requestedScopes: string[]): Promise<Set<string>> {
    const allowed = new Set([namespace]);
    if (requestedScopes.length === 0) return allowed;

    const client = await this.prisma.oidcClient.findUnique({
      where: { clientId },
      select: {
        scopes: {
          where: { scope: { name: { in: requestedScopes } } },
          select: { scope: { select: { services: { select: { service: true } } } } },
        },
      },
    });
    for (const { scope } of client?.scopes ?? []) {
      for (const { service } of scope.services) allowed.add(service);
    }
    return allowed;
  }

  async claimsGetForUser(
    userId: string,
    namespace: string,
    clientId?: string,
    requestedScopes: string[] = [],
  ): Promise<string[]> {
    // Scope gate: own namespace by default; assigned scopes widen — but only
    // the ones this token actually requested (docs/06).
    const allowed =
      clientId !== undefined
        ? await this.allowedNamespacesFor(namespace, clientId, requestedScopes)
        : new Set([namespace]);

    // Namespace-membership gate: whatever the scopes say, a claim only
    // travels if the user still HOLDS its namespace with an ACTIVE membership
    // (per-namespace disable). Dropping a namespace is a hard revoke that
    // needs no grant bookkeeping — rows survive for audit but stop appearing
    // in tokens immediately.
    const held = await this.prisma.userNamespace.findMany({
      where: { userId },
      select: { service: true, status: true },
    });
    const memberOf = new Set(held.filter((r) => r.status === 'active').map((r) => r.service));
    if (memberOf.size === 0) return [];

    // Resolve each source independently. Group claim rules and group role
    // assignments remain in their own tables and are never copied into the
    // user's direct Grant or UserRole rows.
    const contributions = await this.claimsGetSourcesForUser(userId);
    const keys = new Set<string>();
    for (const contribution of contributions) keys.add(contribution.claimKey);

    // Only claims in the token's allowed namespaces travel — the token is
    // aud-bound to `namespace`, so cross-namespace claims are additive
    // widening the client asked for, never a replacement audience.
    const applicable = [...keys].filter((key) => {
      const service = key.split('.')[0];
      return memberOf.has(service) && allowed.has(service);
    });
    if (applicable.length === 0) return [];

    // Canonical reduction (docs/04): collapse complete controllers into
    // `service.controller` and complete services into `service`, so a user
    // granted every action/controller of a node gets the single wildcard
    // claim instead of the leaves. Completeness is judged against the
    // APPROVED catalog only; stored grant rows stay raw (provenance/audit).
    const services = [...new Set(applicable.map((key) => key.split('.')[0]!))];
    const catalogEntries = await this.prisma.claimCatalogEntry.findMany({
      where: { service: { in: services }, status: 'approved' },
      select: { service: true, controller: true, action: true },
    });
    return reduceClaims(applicable, catalogEntries);
  }

  /** The user's direct grant pattern only. */
  async claimsListForUser(userId: string): Promise<string[]> {
    const rows = await this.prisma.grant.findMany({
      where: { userId, grantedBy: { not: 'group-rule' } },
      select: { claimKey: true },
      orderBy: { claimKey: 'asc' },
    });
    return normalizeClaimPattern(rows.map((row) => row.claimKey));
  }

  /**
   * Raw source contributions for token minting and admin/service source
   * views. Each group rule and role assignment remains visible even when
   * another source grants the same key.
   */
  async claimsGetSourcesForUser(userId: string): Promise<ClaimSourceContribution[]> {
    const [grants, userRoles, observedGroups, localGroups] = await Promise.all([
      this.prisma.grant.findMany({
        where: { userId, grantedBy: { not: 'group-rule' } },
        orderBy: { claimKey: 'asc' },
      }),
      this.prisma.userRole.findMany({
        where: { userId, assignedBy: { not: 'group-rule' } },
        include: { role: { include: { claims: { select: { claimKey: true, addedBy: true, createdAt: true } } } } },
      }),
      this.prisma.userAdGroup.findMany({ where: { userId }, select: { groupKey: true } }),
      this.prisma.adGroup.findMany({
        where: { source: 'local', status: 'active', localMembers: { some: { userId } } },
        include: {
          claims: { select: { claimKey: true, createdAt: true } },
          roles: {
            include: {
              role: {
                select: {
                  id: true,
                  name: true,
                  namespace: true,
                  claims: { select: { claimKey: true, addedBy: true, createdAt: true } },
                },
              },
            },
          },
        },
      }),
    ]);

    const adGroups = observedGroups.length
      ? await this.prisma.adGroup.findMany({
          where: {
            source: 'ad',
            status: 'active',
            groupKey: { in: observedGroups.map((group) => group.groupKey) },
          },
          include: {
            claims: { select: { claimKey: true, createdAt: true } },
            roles: {
              include: {
                role: {
                  select: {
                    id: true,
                    name: true,
                    namespace: true,
                    claims: { select: { claimKey: true, addedBy: true, createdAt: true } },
                  },
                },
              },
            },
          },
        })
      : [];

    const direct: ClaimSourceContribution[] = grants.map((grant) => ({
      claimKey: grant.claimKey,
      sourceType: 'direct',
      sourceId: grant.id,
      sourceName: 'Direct grant',
      grantedBy: grant.grantedBy,
      reason: grant.reason,
      createdAt: grant.createdAt,
    }));
    const roles: ClaimSourceContribution[] = userRoles.flatMap((assignment) =>
      assignment.role.claims.map((claim) => ({
        claimKey: claim.claimKey,
        sourceType: 'role' as const,
        sourceId: assignment.role.id,
        sourceName: assignment.role.name,
        grantedBy: assignment.assignedBy,
        reason: assignment.reason,
        createdAt: assignment.assignedAt,
      })),
    );
    const groups = [...adGroups, ...localGroups];
    const groupClaims: ClaimSourceContribution[] = groups.flatMap((group) =>
      group.claims.map((claim) => ({
        claimKey: claim.claimKey,
        sourceType: 'group-claim' as const,
        sourceId: group.id,
        sourceName: group.groupName,
        grantedBy: `group:${group.groupKey}`,
        reason: null,
        createdAt: claim.createdAt,
      })),
    );
    const groupRoles: ClaimSourceContribution[] = groups.flatMap((group) =>
      group.roles.flatMap((assignment) =>
        assignment.role.claims.map((claim) => ({
          claimKey: claim.claimKey,
          sourceType: 'group-role' as const,
          sourceId: `${group.id}:${assignment.role.id}`,
          sourceName: `${group.groupName} → ${assignment.role.name}`,
          grantedBy: `group:${group.groupKey}:role:${assignment.role.name}`,
          reason: null,
          createdAt: assignment.createdAt,
        })),
      ),
    );

    return [...direct, ...roles, ...groupClaims, ...groupRoles].sort(
      (a, b) =>
        a.claimKey.localeCompare(b.claimKey) ||
        a.sourceType.localeCompare(b.sourceType) ||
        a.sourceName.localeCompare(b.sourceName) ||
        a.sourceId.localeCompare(b.sourceId),
    );
  }

  /** Replace one namespace's complete direct grant pattern atomically. */
  async claimsSetDirectForUser(
    userId: string,
    namespace: string,
    claimKeys: unknown,
    grantedBy: string,
    expectedClaims?: unknown,
    reason = 'admin console direct grants',
  ): Promise<ClaimPatternReplaceResult> {
    return this.replaceDirectPattern(userId, namespace, claimKeys, grantedBy, expectedClaims, reason, false);
  }

  private async replaceDirectPattern(
    userId: string,
    namespace: string,
    claimKeys: unknown,
    grantedBy: string,
    expectedClaims: unknown,
    reason: string,
    requireActiveMembership: boolean,
  ): Promise<ClaimPatternReplaceResult> {
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(namespace)) {
      throw new ClaimValidationError(`invalid namespace '${namespace}'`);
    }
    // Reject foreign keys before catalog lookups, so a trusted service can
    // only probe claim registration in its own namespace. Validation below
    // still checks every submitted item, including redundant descendants.
    const submitted = normalizeClaimPattern(claimKeys);
    const foreignSubmitted = submitted.filter((key) => key.split('.')[0] !== namespace);
    if (foreignSubmitted.length > 0) {
      throw new ClaimValidationError(
        `claims outside the '${namespace}' namespace are not settable: ${foreignSubmitted.join(', ')}`,
      );
    }
    const wanted = await validateClaimPattern(this.prisma, claimKeys);
    const foreign = wanted.filter((key) => key.split('.')[0] !== namespace);
    if (foreign.length > 0) {
      throw new ClaimValidationError(`claims outside the '${namespace}' namespace are not settable: ${foreign.join(', ')}`);
    }
    const expected = expectedClaims === undefined ? undefined : normalizeClaimPattern(expectedClaims);
    if (expected?.some((key) => key.split('.')[0] !== namespace)) {
      throw new ClaimValidationError(`expectedClaims must contain only '${namespace}' claims`);
    }

    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { status: true } });
    if (!user) throw new ClaimNotFoundError(`unknown user '${userId}'`);
    if (wanted.length > 0 && user.status !== 'active') {
      throw new ClaimValidationError(`user '${userId}' is not active — claims require an active user`);
    }

    if (requireActiveMembership || wanted.length > 0) {
      const membership = await this.prisma.userNamespace.findUnique({
        where: { userId_service: { userId, service: namespace } },
        select: { status: true },
      });
      if (!membership) throw new ClaimNotFoundError(`user '${userId}' is not related to '${namespace}'`);
      if (membership.status !== 'active') {
        throw new ClaimValidationError(`user '${userId}' is disabled in the '${namespace}' namespace`);
      }
    }

    const changed = await this.prisma.$transaction(async (tx) => {
      const rows = await tx.grant.findMany({
        where: { userId, grantedBy: { not: 'group-rule' } },
        select: { id: true, claimKey: true },
      });
      const inNamespace = rows.filter(
        (row) => row.claimKey === namespace || row.claimKey.startsWith(`${namespace}.`),
      );
      const current = inNamespace.map((row) => row.claimKey).sort();
      if (expected && JSON.stringify(normalizeClaimPattern(current)) !== JSON.stringify(expected)) {
        throw new ClaimConflictError(`direct claims in '${namespace}' changed; reload the current pattern and retry`);
      }

      const currentSet = new Set(current);
      const wantedSet = new Set(wanted);
      const added = wanted.filter((key) => !currentSet.has(key));
      const removed = current.filter((key) => !wantedSet.has(key));
      const kept = wanted.filter((key) => currentSet.has(key));
      const removedIds = inNamespace.filter((row) => !wantedSet.has(row.claimKey)).map((row) => row.id);
      if (removedIds.length > 0) await tx.grant.deleteMany({ where: { id: { in: removedIds } } });
      if (added.length > 0) {
        await tx.grant.createMany({
          data: added.map((claimKey) => ({ userId, claimKey, grantedBy, reason })),
        });
      }
      return { namespace, claims: wanted, added, removed, kept };
    }, { isolationLevel: 'Serializable' });

    if (changed.added.length > 0 || changed.removed.length > 0) await this.notifyClaimsUpdated(userId);
    return changed;
  }

  /** Public fan-out for the /svc surface (see the contract doc). */
  async claimsNotify(userId: string): Promise<void> {
    return this.notifyClaimsUpdated(userId);
  }

  /** @see ClaimsServiceContract.claimsSetByClient — the trust-guarded write. */
  async claimsSetByClient(
    clientId: string,
    namespace: string,
    userId: string,
    claimKeys: unknown,
    expectedClaims?: unknown,
  ): Promise<ClaimPatternReplaceResult> {
    // Related users only: the target must hold this namespace membership,
    // and the membership must be ACTIVE, even when clearing the pattern.
    const membership = await this.prisma.userNamespace.findUnique({
      where: { userId_service: { userId, service: namespace } },
    });
    if (!membership) {
      throw new ClaimNotFoundError(`user '${userId}' is not related to this service (no '${namespace}' membership)`);
    }
    if (membership.status !== 'active') {
      throw new ClaimValidationError(`user '${userId}' is disabled in the '${namespace}' namespace`);
    }

    // Active user — same rule as admin direct grants.
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { status: true } });
    if (!user) throw new ClaimNotFoundError(`unknown user '${userId}'`);
    if (user.status !== 'active') {
      throw new ClaimValidationError(`user '${userId}' is not active`);
    }

    return this.replaceDirectPattern(
      userId,
      namespace,
      claimKeys,
      `svc:${clientId}`,
      expectedClaims,
      'trusted service write',
      true,
    );
  }

  async claimCatalogGetTree(): Promise<
    Array<{
      service: string;
      controllers: Array<{
        controller: string;
        actions: Array<{ action: string; source: string; title: string | null }>;
      }>;
    }>
  > {
    const entries = await this.prisma.claimCatalogEntry.findMany({
      where: { status: 'approved' },
      orderBy: [{ service: 'asc' }, { controller: 'asc' }, { action: 'asc' }],
    });

    const services = new Map<string, Map<string, Array<{ action: string; source: string; title: string | null }>>>();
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
      // `source` lets an admin see whether a claim came from a client's sync
      // ('broker') or was registered by hand ('admin'/'seed') — which is also
      // who is allowed to retire it via reconciliation.
      actions.push({ action: e.action, source: e.source, title: e.title });
    }

    return [...services.entries()].map(([service, controllers]) => ({
      service,
      controllers: [...controllers.entries()].map(([controller, actions]) => ({ controller, actions })),
    }));
  }

  async claimCatalogUpsert(
    entries: Array<{ key: string; title?: string }>,
    registeredBy?: string,
  ): Promise<void> {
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
        // Re-registering is how an admin deliberately reopens a retired entry
        // (the console makes it one click). Without the status reset the
        // upsert would refresh a hidden row and report success while the
        // claim stayed un-grantable. Mirrors the broker path, which reopens
        // a retired key when the client declares it again.
        update: { title, syncedAt: new Date(), status: 'approved' },
        create: {
          key,
          service: parsed.service,
          controller: parsed.controller!,
          action: parsed.action,
          title,
          status: 'approved', // registration only makes it grantable — no approval step exists
          source: 'admin',
          registeredBy: registeredBy ?? 'admin',
          registeredAt: new Date(),
        },
      });
    }
    if (skipped.length > 0) {
      throw new ClaimValidationError(
        `catalog leaves must be FULL keys (service.controller.action) — skipped: ${skipped.join(', ')}`,
      );
    }
  }

  /**
   * Reconcile a client's declared catalog (docs/04 Event A).
   *
   * `entries` arrive with keys already qualified by the caller from the
   * VERIFIED publisher identity — this method trusts them and never parses a
   * namespace out of a payload.
   *
   * Behaviours:
   * - new key            → approved, source 'broker' (being in the catalog
   *                        only makes it grantable; the admin grant is the
   *                        access decision, so no approval step exists)
   * - existing approved  → refresh title + syncedAt
   * - existing retired   → reopen to approved (the claim is exposed again)
   * - missing            → RETIRE rows this client previously declared and no
   *                        longer does. Only `source = 'broker'` rows are
   *                        eligible: admin- and seed-registered entries in the
   *                        same namespace are never touched by a client sync.
   */
  async claimsCatalogSync(
    service: string,
    entries: Array<{ key: string; title?: string }>,
  ): Promise<{ created: number; refreshed: number; reopened: number; retired: number }> {
    let created = 0;
    let refreshed = 0;
    let reopened = 0;

    for (const { key, title } of entries) {
      // Defence in depth: the key must parse AND belong to this namespace.
      const parsed = parseClaimKey(key);
      if (!parsed?.action || parsed.service !== service) {
        throw new ClaimValidationError(`catalog key '${key}' is not a '${service}' claim`);
      }

      const existing = await this.prisma.claimCatalogEntry.findUnique({ where: { key } });
      if (!existing) {
        await this.prisma.claimCatalogEntry.create({
          data: {
            key,
            service: parsed.service,
            controller: parsed.controller!,
            action: parsed.action,
            title,
            status: 'approved',
            source: 'broker',
          },
        });
        created++;
        continue;
      }

      if (existing.status === 'retired') {
        // Declared again → exposed again. source stays whatever it was: a
        // re-declared admin entry is still an admin entry.
        await this.prisma.claimCatalogEntry.update({
          where: { key },
          data: { title, status: 'approved', syncedAt: new Date() },
        });
        reopened++;
        continue;
      }

      await this.prisma.claimCatalogEntry.update({
        where: { key },
        data: { title, syncedAt: new Date() },
      });
      refreshed++;
    }

    // Reconcile: anything this client declared before but no longer does.
    const declared = entries.map((e) => e.key);
    const stale = await this.prisma.claimCatalogEntry.findMany({
      where: {
        service,
        source: 'broker', // never retire an admin/seed entry
        status: { not: 'retired' },
        key: { notIn: declared },
      },
      select: { key: true },
    });
    if (stale.length > 0) {
      await this.prisma.claimCatalogEntry.updateMany({
        where: { key: { in: stale.map((s) => s.key) } },
        data: { status: 'retired' },
      });
    }

    return { created, refreshed, reopened, retired: stale.length };
  }

  /**
   * Retire (or un-retire) a catalog entry. Retiring is how a decommissioned
   * claim stops being grantable — reconciliation does this automatically for
   * claims a client no longer declares, and an admin can do it by hand here.
   * There is no "approve" counterpart: entries are grantable on arrival.
   */
  async claimCatalogSetStatus(key: string, status: 'approved' | 'retired', actor: string): Promise<void> {
    const entry = await this.prisma.claimCatalogEntry.findUnique({ where: { key } });
    if (!entry) throw new ClaimNotFoundError(`catalog entry '${key}' not found`);

    await this.prisma.claimCatalogEntry.update({
      where: { key },
      data: {
        status,
        // Record who flipped it back to grantable; retiring preserves the
        // original registration provenance for audit.
        ...(status === 'approved'
          ? { registeredBy: entry.registeredBy ?? actor, registeredAt: entry.registeredAt ?? new Date() }
          : {}),
      },
    });

    // Users holding grants for a just-retired claim keep their rows (audit
    // trail); replacing a source pattern still rejects the retired key, and
    // existing access tokens age out with their TTL (docs/04).
  }
}
