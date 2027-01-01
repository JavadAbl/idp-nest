import { Inject, Injectable, Logger } from '@nestjs/common';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';
import { BrokerService } from '#common/infrastructure/broker/broker.service.js';
import { BROKER_IDP_KEY } from '#common/infrastructure/broker/broker.module.js';
import { ClaimConflictError, ClaimNotFoundError, ClaimValidationError } from './claim-errors.js';
import { normalizeClaimPattern, roleNamespaceOf, validateClaimPattern } from './claim-validation.js';
import { qualifyClientName } from '#common/utils/client-name.js';
import { GetManyQueryType } from '#common/dto/request/get-many-query.js';
import { buildFindManyArgs } from '#common/utils/prisma-util.js';

/**
 * Roles (docs/04): named, reusable collections of claim keys — the renamed
 * claim bundle. Assigning a role to a user makes every key in it travel in
 * that user's tokens — WITHOUT writing per-user Grant rows. The union
 * happens at mint time (claims.service.ts claimsGetForUser), so editing a
 * role's membership re-propagates to every holder on their next token.
 *
 * A role is bound to a SINGLE namespace: every claim key it holds must
 * share the same first segment (an 'hr-admin' role may only carry hr.*
 * claims). The namespace is stored independently from its pattern, so an
 * empty pattern still has a stable assignment gate. A user may hold ZERO
 * or many roles; each role's namespace must be one the user holds.
 *
 * Write rules mirror the direct-grant path:
 * - claim keys are validated with the SAME catalog rules (a full key must
 *   be an approved catalog leaf; shorter keys are wildcard grants) so a
 *   role can never smuggle in a key a direct grant would reject.
 * - every role edit publishes iam.user.claims.updated for each holder,
 *   so services flush cached profiles immediately.
 */

export interface RoleView {
  id: string;
  name: string;
  /** Namespace owner stored independently of the claim pattern. */
  namespace: string;
  description: string | null;
  claims: string[];
  userCount: number;
  createdAt: Date;
  updatedAt: Date;
}

const NAME_RE = /^[a-z0-9][a-z0-9_-]{1,49}$/;

/** The single namespace a set of claim keys must share: every key's first
 *  segment. Throws when keys span namespaces — the single-namespace
 *  constraint above, enforced at create AND at every membership edit. */
function namespaceOf(claimKeys: string[]): string {
  return roleNamespaceOf(claimKeys);
}

@Injectable()
export class RoleService {
  private readonly logger = new Logger(RoleService.name);

  constructor(
    private readonly prisma: PrismaProvider,
    private readonly broker: BrokerService,
    @Inject(BROKER_IDP_KEY) private readonly brokerIdpKey: string,
  ) {}

  // ── read ──────────────────────────────────────────────────

  async listRolesGetMany(query: GetManyQueryType): Promise<{ items: RoleView[]; totalCount: number }> {
    return this.getManyRoles(query);
  }

  async listRolesInNamespaceGetMany(
    namespace: string,
    query: GetManyQueryType,
  ): Promise<{ items: RoleView[]; totalCount: number }> {
    return this.getManyRoles(query, { namespace });
  }

  private async getManyRoles(
    query: GetManyQueryType,
    where?: { namespace?: string },
  ): Promise<{ items: RoleView[]; totalCount: number }> {
    const args = buildFindManyArgs<'Role'>(query, {
      where,
      searchableFields: ['name', 'description'],
      sortableFields: ['id', 'name', 'description', 'createdAt', 'updatedAt'],
      defaultSortBy: 'name',
      defaultSortOrder: 'asc',
    });
    const [roles, totalCount] = await Promise.all([
      this.prisma.role.findMany({
        ...args,
        include: { claims: { select: { claimKey: true } }, _count: { select: { users: true } } },
      }),
      this.prisma.role.count({ where: args.where }),
    ]);
    return { items: roles.map((role) => this.toView(role)), totalCount };
  }

  async getRole(id: string): Promise<RoleView> {
    const r = await this.prisma.role.findUnique({
      where: { id },
      include: { claims: { select: { claimKey: true } }, _count: { select: { users: true } } },
    });
    if (!r) throw new ClaimNotFoundError(`role '${id}' not found`);
    return this.toView(r);
  }

  /**
   * The claim keys a user's roles contribute — the mint-time union source
   * (claimsGetForUser) and the /svc view. Direct grants are NOT included;
   * callers union the two.
   */
  async roleKeysForUser(userId: string): Promise<string[]> {
    const rows = await this.prisma.userRole.findMany({
      where: { userId, assignedBy: { not: 'group-rule' } },
      include: { role: { include: { claims: { select: { claimKey: true } } } } },
    });
    const keys = new Set<string>();
    for (const row of rows) for (const c of row.role.claims) keys.add(c.claimKey);
    return [...keys].sort();
  }

  /** Which roles a user holds, for the console's per-user view. */
  async rolesForUser(userId: string): Promise<Array<{ id: string; name: string; namespace: string; claims: string[] }>> {
    const rows = await this.prisma.userRole.findMany({
      where: { userId, assignedBy: { not: 'group-rule' } },
      include: { role: { include: { claims: { select: { claimKey: true } } } } },
    });
    return rows.map((r) => ({
      id: r.roleId,
      name: r.role.name,
      namespace: r.role.namespace,
      claims: r.role.claims.map((c) => c.claimKey).sort(),
    }));
  }

  // ── namespace-scoped operations (/svc surface) ────────────
  //
  // A trusted client manages roles inside its OWN service namespace only.
  // A role's namespace is stored independently of its claim pattern.
  // Cross-namespace ids are reported as not-found — a client must not even
  // learn that a role in another namespace exists.

  /** Create a role in `namespace`; every claim key must live there. The
   *  stored role name is namespaced as `<namespace>_<name>` (idempotent) so
   *  roles created by different clients can never collide on the global
   *  unique name. */
  async createRoleInNamespace(
    namespace: string,
    name: string,
    claimKeys: unknown,
    by: string,
    description?: string,
  ): Promise<RoleView> {
    this.assertKeysInNamespace(namespace, normalizeClaimPattern(claimKeys));
    const claims = await validateClaimPattern(this.prisma, claimKeys);
    this.assertKeysInNamespace(namespace, claims);
    const qualifiedName = qualifyClientName(namespace, name);
    return this.createRole(qualifiedName, claims, by, description);
  }

  /** Edit role metadata in `namespace`. Claim patterns use the dedicated PUT. */
  async updateRoleInNamespace(
    namespace: string,
    id: string,
    payload: { name?: string; description?: string | null },
  ): Promise<RoleView> {
    await this.assertRoleInNamespace(id, namespace);
    const qualified = payload.name !== undefined ? { ...payload, name: qualifyClientName(namespace, payload.name) } : payload;
    return this.updateRole(id, qualified);
  }

  /** Delete a role in `namespace`; holders lose its keys (cascade). */
  async deleteRoleInNamespace(namespace: string, id: string): Promise<void> {
    await this.assertRoleInNamespace(id, namespace);
    return this.deleteRole(id);
  }

  async setRoleClaimPatternInNamespace(
    namespace: string,
    id: string,
    claimKeys: unknown,
    by: string,
    expectedClaims?: unknown,
  ): Promise<RoleView> {
    await this.assertRoleInNamespace(id, namespace);
    return this.setRoleClaimPattern(id, claimKeys, by, expectedClaims);
  }

  /** Assign a role in `namespace` to users; only members of that namespace
   *  are eligible. Non-members and unknown ids get the SAME skip reason so
   *  the client surface is not a user-existence oracle. */
  async assignRoleInNamespace(
    namespace: string,
    roleId: string,
    userIds: string[],
    by: string,
    reason?: string,
  ): Promise<{ assigned: number; assignedIds: string[]; skipped: Array<{ userId: string; reason: string }> }> {
    await this.assertRoleInNamespace(roleId, namespace);
    if (!Array.isArray(userIds)) {
      throw new ClaimValidationError('userIds must be an array of user ids');
    }
    const unique = [...new Set(userIds.filter((id) => typeof id === 'string' && id.trim()))];
    if (unique.length === 0) throw new ClaimValidationError('userIds must not be empty');

    const memberships = await this.prisma.userNamespace.findMany({
      where: { userId: { in: unique }, service: namespace },
      select: { userId: true, status: true },
    });
    const members = new Set(memberships.map((m) => m.userId));
    const activeMembers = new Set(memberships.filter((m) => m.status === 'active').map((m) => m.userId));
    const related = unique.filter((id) => members.has(id));
    const skipped: Array<{ userId: string; reason: string }> = unique
      .filter((id) => !members.has(id))
      .map((userId) => ({ userId, reason: 'user is not related to this service' }));
    // Disabled memberships are reported like non-members (no existence oracle
    // for outsiders) but with a distinct reason so the client can explain it.
    for (const id of related) {
      if (!activeMembers.has(id)) {
        skipped.push({ userId: id, reason: `user is disabled in the '${namespace}' namespace` });
      }
    }
    const eligible = related.filter((id) => activeMembers.has(id));

    if (eligible.length === 0) return { assigned: 0, assignedIds: [], skipped };
    const result = await this.assignRole(roleId, eligible, by, reason);
    return {
      assigned: result.assigned,
      assignedIds: result.assignedIds,
      skipped: [...skipped, ...result.skipped],
    };
  }

  /** Remove one user's assignment from a role in `namespace`. The user must
   *  be related to the service — no existence oracle for outsiders. */
  async unassignRoleInNamespace(namespace: string, roleId: string, userId: string): Promise<void> {
    await this.assertRoleInNamespace(roleId, namespace);
    const member = await this.prisma.userNamespace.findUnique({
      where: { userId_service: { userId, service: namespace } },
      select: { userId: true },
    });
    if (!member) {
      throw new ClaimNotFoundError(`user '${userId}' is not related to this service (no '${namespace}' membership)`);
    }
    return this.unassignRole(roleId, userId);
  }

  /** The roles a user holds that belong to `namespace` (svc user view). */
  async rolesForUserInNamespace(
    namespace: string,
    userId: string,
  ): Promise<Array<{ id: string; name: string; namespace: string; claims: string[] }>> {
    const roles = await this.rolesForUser(userId);
    return roles.filter((r) => r.namespace === namespace);
  }

  private assertKeysInNamespace(namespace: string, claimKeys: string[]): void {
    const foreign = claimKeys.filter((k) => k.split('.')[0] !== namespace);
    if (foreign.length > 0) {
      throw new ClaimValidationError(
        `claims outside the '${namespace}' namespace are not settable by this service: ${foreign.join(', ')}`,
      );
    }
  }

  private async assertRoleInNamespace(id: string, namespace: string): Promise<void> {
    const role = await this.prisma.role.findUnique({ where: { id }, select: { namespace: true } });
    if (!role || role.namespace !== namespace) {
      throw new ClaimNotFoundError(`role '${id}' not found in the '${namespace}' namespace`);
    }
  }

  // ── role CRUD ─────────────────────────────────────────────

  async createRole(
    name: string,
    claimKeys: unknown,
    by: string,
    description?: string,
  ): Promise<RoleView> {
    this.assertRoleName(name);
    const claims = await validateClaimPattern(this.prisma, claimKeys);
    if (claims.length === 0) throw new ClaimValidationError('a role needs at least one claim key');
    const namespace = namespaceOf(claims);

    const existing = await this.prisma.role.findUnique({ where: { name } });
    if (existing) throw new ClaimValidationError(`role name '${name}' is already taken`);

    const created = await this.prisma.role.create({
      data: {
        name,
        namespace,
        description: description ?? null,
        claims: { create: claims.map((claimKey) => ({ claimKey, addedBy: by })) },
      },
      include: { claims: { select: { claimKey: true } }, _count: { select: { users: true } } },
    });
    return this.toView(created);
  }

  /**
   * Replace role metadata. Claim patterns are changed through
   * setRoleClaimPattern. Every holder's
   * effective claims change with their NEXT token — no per-user rows exist,
   * so there is nothing else to update. Publishes claims-updated per holder.
   */
  async updateRole(
    id: string,
    payload: { name?: string; description?: string | null },
  ): Promise<RoleView> {
    const role = await this.prisma.role.findUnique({ where: { id } });
    if (!role) throw new ClaimNotFoundError(`role '${id}' not found`);

    let name = role.name;
    if (payload.name !== undefined && payload.name !== role.name) {
      this.assertRoleName(payload.name);
      const taken = await this.prisma.role.findUnique({ where: { name: payload.name } });
      if (taken) throw new ClaimValidationError(`role name '${payload.name}' is already taken`);
      name = payload.name;
    }

    const updated = await this.prisma.role.update({
      where: { id },
      data: { name, description: payload.description === undefined ? role.description : payload.description },
      include: { claims: { select: { claimKey: true } }, _count: { select: { users: true } } },
    });

    const view = this.toView(updated);
    await this.notifyHolders(id);
    return view;
  }

  /** Replace one role's complete claim pattern. An empty array clears it. */
  async setRoleClaimPattern(
    id: string,
    claimKeys: unknown,
    by: string,
    expectedClaims?: unknown,
  ): Promise<RoleView> {
    const role = await this.prisma.role.findUnique({ where: { id } });
    if (!role) throw new ClaimNotFoundError(`role '${id}' not found`);
    this.assertKeysInNamespace(role.namespace, normalizeClaimPattern(claimKeys));
    const claims = await validateClaimPattern(this.prisma, claimKeys);
    this.assertKeysInNamespace(role.namespace, claims);
    const expected = expectedClaims === undefined ? undefined : normalizeClaimPattern(expectedClaims);
    if (expected) this.assertKeysInNamespace(role.namespace, expected);

    await this.prisma.$transaction(async (tx) => {
      const rows = await tx.roleClaim.findMany({ where: { roleId: id }, select: { claimKey: true } });
      const stored = rows.map((row) => row.claimKey).sort();
      const current = normalizeClaimPattern(stored);
      if (expected && JSON.stringify(current) !== JSON.stringify(expected)) {
        throw new ClaimConflictError(`claims for role '${role.name}' changed; reload the current pattern and retry`);
      }
      if (JSON.stringify(stored) === JSON.stringify(claims)) return;
      await tx.roleClaim.deleteMany({ where: { roleId: id } });
      if (claims.length > 0) {
        await tx.roleClaim.createMany({ data: claims.map((claimKey) => ({ roleId: id, claimKey, addedBy: by })) });
      }
    }, { isolationLevel: 'Serializable' });

    const view = await this.getRole(id);
    await this.notifyHolders(id);
    return view;
  }

  /** Deleting a role drops the assignment rows with it (FK cascade) —
   *  holders simply lose the role's keys; nothing else changes. */
  async deleteRole(id: string): Promise<void> {
    const role = await this.prisma.role.findUnique({ where: { id } });
    if (!role) throw new ClaimNotFoundError(`role '${id}' not found`);
    await this.notifyHolders(id); // before the rows vanish: holders lose keys
    await this.prisma.role.delete({ where: { id } });
  }

  // ── assignment ────────────────────────────────────────────

  /** Assign a role to many users. Per-user failures are reported, not
   *  thrown — one bad id must not
   *  discard the batch.
   *
   *  Namespace gate (docs/06): a user may only receive a role if they hold
   *  the role's namespace — trivial now that a role draws from exactly one
   *  (the bundle-era rule needed every namespace of its whole claim set).
   *  Without the gate, an hr-only user assigned a sales role would carry
   *  dead weight (claimsGetForUser drops non-member keys at mint), so it
   *  is refused loudly here instead. Editing a role later cannot widen its
   *  namespace (single-namespace gate above), so existing assignments can
   *  never outgrow a holder's memberships. */
  async assignRole(
    roleId: string,
    userIds: string[],
    by: string,
    reason?: string,
  ): Promise<{
    assigned: number;
    /** Which ids actually got the role — the UI marks them as holders. */
    assignedIds: string[];
    skipped: Array<{ userId: string; reason: string }>;
  }> {
    const role = await this.prisma.role.findUnique({ where: { id: roleId } });
    if (!role) throw new ClaimNotFoundError(`role '${roleId}' not found`);
    const needed = [role.namespace];

    const unique = [...new Set(userIds.filter((id) => typeof id === 'string' && id.trim()))];
    if (unique.length === 0) throw new ClaimValidationError('userIds must not be empty');

    const users = await this.prisma.user.findMany({ where: { id: { in: unique } }, select: { id: true, status: true } });
    const byId = new Map(users.map((u) => [u.id, u]));

    // Membership gate for the batch — one query, not N (same shape as
    // direct pattern write: rows for THIS role's namespace only, then the
    // per-user diff decides who is missing it.
    const memberships = await this.prisma.userNamespace.findMany({
      where: { userId: { in: unique }, service: { in: needed } },
      select: { userId: true, service: true, status: true },
    });
    const holdsNamespace = new Set(memberships.map((m) => m.userId));
    const activeMembers = new Set(memberships.filter((m) => m.status === 'active').map((m) => m.userId));

    const assigned: string[] = [];
    const skipped: Array<{ userId: string; reason: string }> = [];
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
      if (!holdsNamespace.has(userId)) {
        skipped.push({
          userId,
          reason: `user does not hold the role's namespace '${needed[0]}' — assign the namespace first`,
        });
        continue;
      }
      if (!activeMembers.has(userId)) {
        skipped.push({
          userId,
          reason: `user is disabled in the role's namespace '${needed[0]}'`,
        });
        continue;
      }
      const already = await this.prisma.userRole.findUnique({
        where: { userId_roleId: { userId, roleId } },
      });
      if (already) {
        skipped.push({ userId, reason: 'already assigned' });
        continue;
      }
      await this.prisma.userRole.create({
        data: { userId, roleId, assignedBy: by, reason: reason ?? null },
      });
      assigned.push(userId);
    }

    for (const userId of assigned) await this.notifyClaimsUpdated(userId);
    return { assigned: assigned.length, assignedIds: assigned, skipped };
  }

  /** Remove ONE user's assignment. The user keeps any direct grants. */
  async unassignRole(roleId: string, userId: string): Promise<void> {
    const existing = await this.prisma.userRole.findUnique({
      where: { userId_roleId: { userId, roleId } },
    });
    if (!existing) throw new ClaimNotFoundError(`user '${userId}' does not hold role '${roleId}'`);
    await this.prisma.userRole.delete({ where: { userId_roleId: { userId, roleId } } });
    await this.notifyClaimsUpdated(userId);
  }

  // ── internals ─────────────────────────────────────────────

  private toView(r: {
    id: string;
    name: string;
    namespace: string;
    description: string | null;
    createdAt: Date;
    updatedAt: Date;
    claims: Array<{ claimKey: string }>;
    _count: { users: number };
  }): RoleView {
    const keys = r.claims.map((c) => c.claimKey);
    return {
      id: r.id,
      name: r.name,
      namespace: r.namespace,
      description: r.description,
      claims: normalizeClaimPattern(keys),
      userCount: r._count.users,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    };
  }

  private assertRoleName(name: string): void {
    if (!NAME_RE.test(name)) {
      throw new ClaimValidationError('role name: 2-50 chars, start with a letter/digit, then letters/digits/_/- (lowercase)');
    }
  }

  private async notifyHolders(roleId: string): Promise<void> {
    const groupAssignments = await this.prisma.adGroupRole.findMany({
      where: { roleId },
      select: { adGroup: { select: { source: true, groupKey: true, localMembers: { select: { userId: true } } } } },
    });
    const adKeys = groupAssignments.filter((row) => row.adGroup.source === 'ad').map((row) => row.adGroup.groupKey);
    const [direct, observed] = await Promise.all([
      this.prisma.userRole.findMany({ where: { roleId }, select: { userId: true } }),
      adKeys.length > 0
        ? this.prisma.userAdGroup.findMany({ where: { groupKey: { in: adKeys } }, select: { userId: true } })
        : Promise.resolve([]),
    ]);
    const userIds = new Set(direct.map((row) => row.userId));
    for (const row of observed) userIds.add(row.userId);
    for (const assignment of groupAssignments) {
      for (const member of assignment.adGroup.localMembers) userIds.add(member.userId);
    }
    for (const userId of userIds) await this.notifyClaimsUpdated(userId);
  }

  private async notifyClaimsUpdated(userId: string): Promise<void> {
    await this.broker
      .publish('iam.user.claims.updated', { sub: userId }, this.brokerIdpKey)
      .catch((err) => this.logger.warn(`iam.user.claims.updated publish failed: ${err}`));
  }
}
