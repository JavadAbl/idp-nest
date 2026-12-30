import { Inject, Injectable, Logger } from '@nestjs/common';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';
import { BrokerService } from '#common/infrastructure/broker/broker.service.js';
import { BROKER_IDP_KEY } from '#common/infrastructure/broker/broker.module.js';
import { ClaimNotFoundError, ClaimValidationError } from './claim-errors.js';
import { assertGrantable, roleNamespaceOf } from './claim-validation.js';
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
 * claims). The namespace is derived from the keys, not stored — it cannot
 * drift — and answers 'which namespace does this role serve' from the role
 * alone. A user may hold ZERO or many roles; each role's namespace must be
 * one the user holds (assignment gate below).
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
  /** Derived from the claim set's shared first segment (never stored). */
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
    // every claim must live under the namespace AND at least one must exist:
    // a role is single-namespace by invariant, so `some` alone would also
    // list a malformed multi-namespace row in both namespaces' lists.
    const inNamespace = {
      OR: [{ claimKey: namespace }, { claimKey: { startsWith: `${namespace}.` } }],
    };
    return this.getManyRoles(query, {
      claims: { some: inNamespace, every: inNamespace },
    });
  }

  private async getManyRoles(
    query: GetManyQueryType,
    where?: {
      claims?: {
        some: { OR: Array<{ claimKey: string | { startsWith: string } }> };
        every: { OR: Array<{ claimKey: string | { startsWith: string } }> };
      };
    },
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
      where: { userId },
      include: { role: { include: { claims: { select: { claimKey: true } } } } },
    });
    const keys = new Set<string>();
    for (const row of rows) for (const c of row.role.claims) keys.add(c.claimKey);
    return [...keys].sort();
  }

  /** Which roles a user holds, for the console's per-user view. */
  async rolesForUser(userId: string): Promise<Array<{ id: string; name: string; namespace: string; claims: string[] }>> {
    const rows = await this.prisma.userRole.findMany({
      where: { userId },
      include: { role: { include: { claims: { select: { claimKey: true } } } } },
    });
    return rows.map((r) => ({
      id: r.roleId,
      name: r.role.name,
      namespace: namespaceOf(r.role.claims.map((c) => c.claimKey)),
      claims: r.role.claims.map((c) => c.claimKey).sort(),
    }));
  }

  // ── namespace-scoped operations (/svc surface) ────────────
  //
  // A trusted client manages roles inside its OWN service namespace only.
  // A role's namespace is derived from its claim keys (single-namespace
  // rule above), so ownership is a comparison rather than a stored column.
  // Cross-namespace ids are reported as not-found — a client must not even
  // learn that a role in another namespace exists.

  /** Create a role in `namespace`; every claim key must live there. The
   *  stored role name is namespaced as `<namespace>_<name>` (idempotent) so
   *  roles created by different clients can never collide on the global
   *  unique name. */
  async createRoleInNamespace(
    namespace: string,
    name: string,
    claimKeys: string[],
    by: string,
    description?: string,
  ): Promise<RoleView> {
    if (!Array.isArray(claimKeys)) {
      throw new ClaimValidationError('claimKeys must be an array of claim keys');
    }
    const claims = [...new Set(claimKeys.map((k) => (typeof k === 'string' ? k.trim() : '')).filter(Boolean))];
    this.assertKeysInNamespace(namespace, claims);
    const qualifiedName = qualifyClientName(namespace, name);
    return this.createRole(qualifiedName, claims, by, description);
  }

  /** Edit a role in `namespace`; replacing its claim set may not leave it.
   *  A renamed role is namespaced the same way as creation. */
  async updateRoleInNamespace(
    namespace: string,
    id: string,
    payload: { name?: string; description?: string | null; claimKeys?: string[] },
    by: string,
  ): Promise<RoleView> {
    await this.assertRoleInNamespace(id, namespace);
    if (payload.claimKeys !== undefined) {
      if (!Array.isArray(payload.claimKeys)) {
        throw new ClaimValidationError('claimKeys must be an array of claim keys');
      }
      const claims = [
        ...new Set(payload.claimKeys.map((k) => (typeof k === 'string' ? k.trim() : '')).filter(Boolean)),
      ];
      this.assertKeysInNamespace(namespace, claims);
    }
    const qualified = payload.name !== undefined ? { ...payload, name: qualifyClientName(namespace, payload.name) } : payload;
    return this.updateRole(id, qualified, by);
  }

  /** Delete a role in `namespace`; holders lose its keys (cascade). */
  async deleteRoleInNamespace(namespace: string, id: string): Promise<void> {
    await this.assertRoleInNamespace(id, namespace);
    return this.deleteRole(id);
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
    const role = await this.prisma.role.findUnique({
      where: { id },
      include: { claims: { select: { claimKey: true } } },
    });
    // Empty-claim roles cannot be created through either surface; treat a
    // malformed row as not-in-namespace rather than crashing the comparison.
    if (!role || role.claims.length === 0) {
      throw new ClaimNotFoundError(`role '${id}' not found in the '${namespace}' namespace`);
    }
    const roleNamespace = namespaceOf(role.claims.map((c) => c.claimKey));
    if (roleNamespace !== namespace) {
      throw new ClaimNotFoundError(`role '${id}' not found in the '${namespace}' namespace`);
    }
  }

  // ── role CRUD ─────────────────────────────────────────────

  async createRole(
    name: string,
    claimKeys: string[],
    by: string,
    description?: string,
  ): Promise<RoleView> {
    this.assertRoleName(name);
    const claims = [...new Set(claimKeys.map((k) => k.trim()).filter(Boolean))];
    if (claims.length === 0) throw new ClaimValidationError('a role needs at least one claim key');
    namespaceOf(claims); // single-namespace gate before any catalog work
    for (const key of claims) await this.assertRoleClaim(key);

    const existing = await this.prisma.role.findUnique({ where: { name } });
    if (existing) throw new ClaimValidationError(`role name '${name}' is already taken`);

    const created = await this.prisma.role.create({
      data: {
        name,
        description: description ?? null,
        claims: { create: claims.map((claimKey) => ({ claimKey, addedBy: by })) },
      },
      include: { claims: { select: { claimKey: true } }, _count: { select: { users: true } } },
    });
    return this.toView(created);
  }

  /**
   * Replace a role's claim set (its name too if given). Every holder's
   * effective claims change with their NEXT token — no per-user rows exist,
   * so there is nothing else to update. Publishes claims-updated per holder.
   */
  async updateRole(
    id: string,
    payload: { name?: string; description?: string | null; claimKeys?: string[] },
    by: string,
  ): Promise<RoleView> {
    const role = await this.prisma.role.findUnique({ where: { id }, include: { claims: true } });
    if (!role) throw new ClaimNotFoundError(`role '${id}' not found`);

    let claims = role.claims.map((c) => c.claimKey);
    if (payload.claimKeys !== undefined) {
      claims = [...new Set(payload.claimKeys.map((k) => k.trim()).filter(Boolean))];
      if (claims.length === 0) throw new ClaimValidationError('a role needs at least one claim key');
      namespaceOf(claims); // single-namespace gate: the edit may not widen it
      for (const key of claims) await this.assertRoleClaim(key);
    }

    let name = role.name;
    if (payload.name !== undefined && payload.name !== role.name) {
      this.assertRoleName(payload.name);
      const taken = await this.prisma.role.findUnique({ where: { name: payload.name } });
      if (taken) throw new ClaimValidationError(`role name '${payload.name}' is already taken`);
      name = payload.name;
    }

    // Membership rewrite in one transaction: delete-then-create is simplest
    // and the table is small (a role holds a handful of keys).
    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.roleClaim.deleteMany({ where: { roleId: id } });
      return tx.role.update({
        where: { id },
        data: {
          name,
          description: payload.description === undefined ? role.description : payload.description,
          claims: { create: claims.map((claimKey) => ({ claimKey, addedBy: by })) },
        },
        include: { claims: { select: { claimKey: true } }, _count: { select: { users: true } } },
      });
    });

    const view = this.toView(updated);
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
   *  thrown (same contract as claimsBulkGrant) — one bad id must not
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
    const role = await this.prisma.role.findUnique({
      where: { id: roleId },
      include: { claims: { select: { claimKey: true } } },
    });
    if (!role) throw new ClaimNotFoundError(`role '${roleId}' not found`);
    if (role.claims.length === 0) throw new ClaimValidationError(`role '${roleId}' has no claims`);

    const needed = [namespaceOf(role.claims.map((c) => c.claimKey))];

    const unique = [...new Set(userIds.filter((id) => typeof id === 'string' && id.trim()))];
    if (unique.length === 0) throw new ClaimValidationError('userIds must not be empty');

    const users = await this.prisma.user.findMany({ where: { id: { in: unique } }, select: { id: true, status: true } });
    const byId = new Map(users.map((u) => [u.id, u]));

    // Membership gate for the batch — one query, not N (same shape as
    // claimsBulkGrant): rows for THIS role's namespace only, then the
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
      namespace: namespaceOf(keys),
      description: r.description,
      claims: keys.sort(),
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

  /** Same catalog rules as a direct grant — roles cannot smuggle a key
   *  the grant path would reject (retired / not-in-catalog full keys are
   *  refused; shorter keys are wildcard grants and must at least exist in
   *  the catalog under their service[/controller]). */
  private assertRoleClaim(claimKey: string): Promise<void> {
    return assertGrantable(this.prisma, claimKey);
  }

  private async notifyHolders(roleId: string): Promise<void> {
    const holders = await this.prisma.userRole.findMany({
      where: { roleId },
      select: { userId: true },
    });
    for (const h of holders) await this.notifyClaimsUpdated(h.userId);
  }

  private async notifyClaimsUpdated(userId: string): Promise<void> {
    await this.broker
      .publish('iam.user.claims.updated', { sub: userId }, this.brokerIdpKey)
      .catch((err) => this.logger.warn(`iam.user.claims.updated publish failed: ${err}`));
  }
}
