import { Inject, Injectable, Logger } from '@nestjs/common';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';
import { BrokerService } from '#common/infrastructure/broker/broker.service.js';
import { BROKER_IDP_KEY } from '#common/infrastructure/broker/broker.module.js';
import { ClaimsServiceContract } from '../contracts/claims-service.contract.js';
import { parseClaimKey, reduceClaims } from '#common/utils/claims.js';
import { ClaimNotFoundError, ClaimValidationError } from './claim-errors.js';
import { assertGrantable } from './claim-validation.js';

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

    // Direct grants ∪ the user's roles' claim sets (docs/04): a role is
    // a reusable collection assigned once to many users — its keys travel
    // exactly like grants, so the same membership/audience gates apply.
    // Roles are re-read at every mint: editing a role's membership is
    // instantly effective for every holder on their next token.
    const grantRows = await this.prisma.grant.findMany({ where: { userId }, select: { claimKey: true } });
    const roleRows = await this.prisma.userRole.findMany({
      where: { userId },
      include: { role: { include: { claims: { select: { claimKey: true } } } } },
    });
    const keys = new Set<string>();
    for (const g of grantRows) keys.add(g.claimKey);
    for (const row of roleRows) for (const c of row.role.claims) keys.add(c.claimKey);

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

  /** The user's claim keys as the console shows them: direct grants ∪
   *  role keys — the same union tokens carry (docs/04). */
  async claimsListForUser(userId: string): Promise<string[]> {
    const grantRows = await this.prisma.grant.findMany({ where: { userId }, select: { claimKey: true } });
    const roleRows = await this.prisma.userRole.findMany({
      where: { userId },
      include: { role: { include: { claims: { select: { claimKey: true } } } } },
    });
    const keys = new Set<string>();
    for (const g of grantRows) keys.add(g.claimKey);
    for (const row of roleRows) for (const c of row.role.claims) keys.add(c.claimKey);
    return [...keys].sort();
  }

  async claimGrant(userId: string, claimKey: string, grantedBy: string, reason?: string): Promise<void> {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { status: true } });
    if (!user) throw new ClaimNotFoundError(`unknown user '${userId}'`);
    if (user.status !== 'active') {
      throw new ClaimValidationError(`user '${userId}' is not active — grants require an active user`);
    }
    await this.assertGrantable(claimKey);
    await this.assertMemberOfNamespace(userId, claimKey);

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

    // Namespace-membership gate for the batch: one query, not N. A user who
    // does not hold the claim's namespace (or whose membership in it is
    // disabled) is SKIPPED (reported, not thrown) like the unknown/disabled
    // cases — one bad id must not discard the batch.
    const claimService = claimKey.split('.')[0]!;
    const members = await this.prisma.userNamespace.findMany({
      where: { userId: { in: unique }, service: claimService },
      select: { userId: true, status: true },
    });
    const memberIds = new Set(members.map((m) => m.userId));
    const activeMemberIds = new Set(members.filter((m) => m.status === 'active').map((m) => m.userId));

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
      if (!memberIds.has(userId)) {
        skipped.push({ userId, reason: `user does not hold the '${claimService}' namespace` });
        continue;
      }
      if (!activeMemberIds.has(userId)) {
        skipped.push({ userId, reason: `user is disabled in the '${claimService}' namespace` });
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
   * become security holes). Full keys must reference a catalog entry that is
   * not RETIRED — there is no approval workflow, so being in the catalog is
   * what makes a claim grantable; service/controller-level grants must
   * reference a known node.
   */
  private assertGrantable(claimKey: string): Promise<void> {
    return assertGrantable(this.prisma, claimKey);
  }

  /**
   * Namespace-membership gate for grants (docs/06): the system may only set
   * a claim on a user who HOLDS that claim's namespace. Granting beyond a
   * user's memberships would be dead weight — claimsGetForUser filters it
   * out at mint time anyway — so refuse it loudly instead.
   */
  private async assertMemberOfNamespace(userId: string, claimKey: string): Promise<void> {
    const service = claimKey.split('.')[0]!;
    const row = await this.prisma.userNamespace.findUnique({
      where: { userId_service: { userId, service } },
    });
    if (!row) {
      throw new ClaimValidationError(
        `user '${userId}' does not hold the '${service}' namespace — assign the namespace first`,
      );
    }
    if (row.status !== 'active') {
      throw new ClaimValidationError(
        `user '${userId}' is disabled in the '${service}' namespace`,
      );
    }
  }

  async claimRevoke(userId: string, claimKey: string): Promise<void> {
    await this.prisma.grant.deleteMany({ where: { userId, claimKey } });
    await this.notifyClaimsUpdated(userId);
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
    claimKeys: string[],
  ): Promise<{ added: string[]; removed: string[]; kept: string[] }> {
    if (!Array.isArray(claimKeys)) {
      throw new ClaimValidationError('claims must be an array of claim keys');
    }
    const wanted = [...new Set(claimKeys.map((k) => (typeof k === 'string' ? k.trim() : '')).filter(Boolean))];

    // 1) Namespace boundary: every key must live in THIS client's namespace.
    //    A trusted client is trusted inside its own slice, nowhere else.
    const foreign = wanted.filter((k) => k.split('.')[0] !== namespace);
    if (foreign.length > 0) {
      throw new ClaimValidationError(
        `claims outside the '${namespace}' namespace are not settable by this service: ${foreign.join(', ')}`,
      );
    }

    // 2) Catalog: every key must be a declared, approved claim — a trusted
    //    client may not invent claims the IdP has never seen.
    if (wanted.length > 0) {
      const entries = await this.prisma.claimCatalogEntry.findMany({
        where: { key: { in: wanted }, service: namespace },
        select: { key: true, status: true },
      });
      const okKeys = new Set(entries.filter((e) => e.status === 'approved').map((e) => e.key));
      const invalid = wanted.filter((k) => !okKeys.has(k));
      if (invalid.length > 0) {
        throw new ClaimValidationError(
          `claims not in the approved catalog: ${invalid.join(', ')} — declare them in the service first (catalog sync)`,
        );
      }
    }

    // 3) Related users only: the target must hold this namespace membership,
    //    and the membership must be ACTIVE (per-namespace disable blocks writes).
    const membership = await this.prisma.userNamespace.findUnique({
      where: { userId_service: { userId, service: namespace } },
    });
    if (!membership) {
      throw new ClaimNotFoundError(`user '${userId}' is not related to this service (no '${namespace}' membership)`);
    }
    if (membership.status !== 'active') {
      throw new ClaimValidationError(`user '${userId}' is disabled in the '${namespace}' namespace`);
    }

    // 4) Active user — same rule as admin grants.
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { status: true } });
    if (!user) throw new ClaimNotFoundError(`unknown user '${userId}'`);
    if (user.status !== 'active') {
      throw new ClaimValidationError(`user '${userId}' is not active`);
    }

    // 5) Replace-exact: diff against the user's CURRENT grants in this
    //    namespace ONLY. Other namespaces' grants are never touched — the
    //    client's write is scoped to its own slice by construction.
    const current = await this.prisma.grant.findMany({
      where: { userId },
      select: { claimKey: true },
    });
    const mineNow = new Set(current.map((g) => g.claimKey).filter((k) => k.split('.')[0] === namespace));
    const wantedSet = new Set(wanted);
    const added = wanted.filter((k) => !mineNow.has(k));
    const removed = [...mineNow].filter((k) => !wantedSet.has(k));
    const kept = wanted.filter((k) => mineNow.has(k));

    if (added.length > 0) {
      await this.prisma.grant.createMany({
        data: added.map((claimKey) => ({
          userId,
          claimKey,
          grantedBy: `svc:${clientId}`,
          reason: 'trusted service write',
        })),
      });
    }
    if (removed.length > 0) {
      await this.prisma.grant.deleteMany({
        where: { userId, claimKey: { in: removed } },
      });
    }

    if (added.length > 0 || removed.length > 0) {
      await this.notifyClaimsUpdated(userId);
    }
    return { added, removed, kept };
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
    // trail), but claimGrant re-checks the catalog — the key stops being
    // grantable; existing tokens age out with their TTL (docs/04).
  }
}
