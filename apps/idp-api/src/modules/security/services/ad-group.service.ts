import { Inject, Injectable, Logger } from '@nestjs/common';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';
import { BrokerService } from '#common/infrastructure/broker/broker.service.js';
import { BROKER_IDP_KEY } from '#common/infrastructure/broker/broker.module.js';
import { SecurityEventService } from './security-event.service.js';
import {
  localGroupName,
  parseAdGroup,
  parseAdGroups,
  type ParsedAdGroup,
} from '#common/utils/ad-group.js';
import { assertGrantable, roleNamespaceOf } from '#modules/claims/services/claim-validation.js';
import { assertKnownNamespaces } from '#modules/claims/services/namespace.service.js';
import { ClaimNotFoundError, ClaimValidationError } from '#modules/claims/services/claim-errors.js';
import { buildFindManyArgs } from '#common/utils/prisma-util.js';
import { GetManyQueryType } from '#common/dto/request/get-many-query.js';

export interface AdGroupRoleView {
  id: string;
  name: string;
  /** Derived from the role's claim keys (single-namespace rule). */
  namespace: string;
}

export interface AdGroupView {
  id: string;
  groupKey: string;
  groupName: string;
  /** 'ad' = auto-provisioned from directory memberOf; 'local' = manual group */
  source: 'ad' | 'local';
  status: 'active' | 'disabled';
  namespaces: string[];
  roles: AdGroupRoleView[];
  claims: string[];
  memberCount: number;
  updatedAt: Date;
}

export interface AdGroupMember {
  id: string;
  username: string;
  displayName: string | null;
  email: string | null;
  status: string;
  adEnabled: boolean;
  seenAt: Date;
}

/**
 * AD groups (docs/03): directory security groups the admin can assign
 * namespaces, roles, and claims to.
 *
 * Membership is observed at AD login and directory sync (memberOf → the
 * UserAdGroup table, so the console can list members). Groups themselves are
 * provisioned automatically — every group seen in the directory or in a
 * user's memberOf gets an AdGroup row (like users are imported from AD), so
 * the console never has to "add" groups by hand. Admins may also create
 * manual LOCAL groups (source='local', name postfixed ' (local)' to avoid
 * colliding with AD CNs); their membership lives in LocalGroupMember, which
 * directory sync never touches.
 * `applyGroupsForUser` runs at every AD login (and on sync for users whose
 * membership changed):
 *  1. records the login's groups (CN extracted from DNs, case-insensitive),
 *  2. loads the ACTIVE configured groups matching them + local groups the
 *     user is an explicit member of,
 *  3. reconciles group-derived rows in dependency order —
 *     namespaces first (so roles/claims in a namespace the group itself
 *     granted become applicable in the same pass), then roles, then claims.
 * Rows are tagged assignedBy / grantedBy = 'group-rule' so admin/manual
 * assignments are never touched; stale group-derived rows are removed.
 * A disabled group contributes nothing (and never blocks login).
 */
@Injectable()
export class AdGroupService {
  private readonly logger = new Logger(AdGroupService.name);

  constructor(
    private readonly prisma: PrismaProvider,
    private readonly securityEvents: SecurityEventService,
    private readonly broker: BrokerService,
    @Inject(BROKER_IDP_KEY) private readonly brokerIdpKey: string,
  ) {}

  // ── login/sync application ────────────────────────────────

  /**
   * Auto-provision AdGroup rows for groups seen in the directory or in a
   * user's memberOf (same idea as importing AD users). Existing rows are
   * never re-enabled or have their assignments touched — only the display
   * name follows case changes in AD. Returns how many groups were created.
   */
  async ensureGroups(parsed: ParsedAdGroup[], createdBy: string): Promise<number> {
    if (parsed.length === 0) return 0;
    const unique = [...new Map(parsed.map((p) => [p.groupKey, p])).values()];
    const existing = await this.prisma.adGroup.findMany({
      where: { groupKey: { in: unique.map((p) => p.groupKey) }, source: 'ad' },
      select: { id: true, groupKey: true, groupName: true },
    });
    const byKey = new Map(existing.map((g) => [g.groupKey, g]));

    let created = 0;
    for (const p of unique) {
      const current = byKey.get(p.groupKey);
      if (!current) {
        try {
          const row = await this.prisma.adGroup.create({
            data: { groupKey: p.groupKey, groupName: p.groupName, source: 'ad', status: 'active', createdBy },
            select: { id: true, groupKey: true, groupName: true },
          });
          byKey.set(p.groupKey, row);
          created++;
        } catch (err) {
          // P2002 = a concurrent login/sync created the same group first
          // (or a local group already owns this key).
          if ((err as { code?: string }).code !== 'P2002') throw err;
        }
      } else if (current.groupName !== p.groupName) {
        await this.prisma.adGroup.update({
          where: { id: current.id },
          data: { groupName: p.groupName },
        });
      }
    }
    return created;
  }

  /**
   * Record the last-observed AD group membership for one user.
   * Returns true when the set of groups changed (added/removed), which is
   * what the directory sync uses to decide whether rules must be re-applied.
   */
  async syncUserMembership(userId: string, parsed: ParsedAdGroup[], seenAt = new Date()): Promise<boolean> {
    const existing = await this.prisma.userAdGroup.findMany({ where: { userId } });
    const byKey = new Map(existing.map((r) => [r.groupKey, r]));
    const incoming = new Set(parsed.map((p) => p.groupKey));

    const gone = existing.filter((r) => !incoming.has(r.groupKey));
    if (gone.length > 0) {
      await this.prisma.userAdGroup.deleteMany({
        where: { userId, groupKey: { in: gone.map((g) => g.groupKey) } },
      });
    }

    for (const p of parsed) {
      const current = byKey.get(p.groupKey);
      if (!current) {
        await this.prisma.userAdGroup.create({
          data: { userId, groupKey: p.groupKey, groupName: p.groupName, dn: p.dn ?? null, seenAt },
        });
      } else if (current.groupName !== p.groupName || (p.dn && current.dn !== p.dn)) {
        await this.prisma.userAdGroup.update({
          where: { id: current.id },
          data: { groupName: p.groupName, dn: p.dn ?? current.dn, seenAt },
        });
      } else {
        await this.prisma.userAdGroup.update({ where: { id: current.id }, data: { seenAt } });
      }
    }
    return gone.length > 0 || parsed.some((p) => !byKey.has(p.groupKey));
  }

  /**
   * Apply group assignments to one user. Called at every AD login (with the
   * login's memberOf list) and by the directory sync for users whose
   * membership changed. Local-group membership (LocalGroupMember) is always
   * included, regardless of source. Returns the claim keys that were applied.
   */
  async applyGroupsForUser(userId: string, username: string, groups: string[]): Promise<string[]> {
    const parsed = parseAdGroups(groups);
    const now = new Date();
    await this.syncUserMembership(userId, parsed, now);
    await this.ensureGroups(parsed, 'ad-login');
    return this.reconcileUserGroups(userId, username);
  }

  /**
   * Re-apply a user's group assignments without touching their observed AD
   * membership. Used at local login and when an admin edits a local group's
   * membership (apply immediately rather than waiting for next login).
   */
  async reapplyUserGroups(userId: string, username: string): Promise<string[]> {
    return this.reconcileUserGroups(userId, username);
  }

  /** Shared group-rule reconciliation over observed AD + local memberships. */
  private async reconcileUserGroups(userId: string, username: string): Promise<string[]> {
    const observed = await this.prisma.userAdGroup.findMany({
      where: { userId },
      select: { groupKey: true, groupName: true, dn: true },
    });
    const groupKeys = observed.map((r) => r.groupKey);
    const includeShape = {
      namespaces: { select: { service: true } },
      roles: {
        include: {
          role: {
            select: { id: true, claims: { select: { claimKey: true } } },
          },
        },
      },
      claims: { select: { claimKey: true } },
    } as const;

    // AD-sourced groups match observed memberOf keys; local groups match by
    // explicit LocalGroupMember rows. A local group's '(local)' key can never
    // collide with an AD CN.
    const [adMatched, localMatched] = await Promise.all([
      groupKeys.length > 0
        ? this.prisma.adGroup.findMany({
            where: { groupKey: { in: groupKeys }, source: 'ad' },
            include: includeShape,
          })
        : Promise.resolve([]),
      this.prisma.adGroup.findMany({
        where: { source: 'local', localMembers: { some: { userId } } },
        include: includeShape,
      }),
    ]);
    const matched = [...adMatched, ...localMatched];
    const groups = [...observed.map((r) => r.dn ?? r.groupName), ...localMatched.map((g) => g.groupName)];

    const active = matched.filter((g) => g.status === 'active');
    const disabled = matched.filter((g) => g.status !== 'active');

    // Desired sets from the active groups.
    const desiredNamespaces = new Set<string>();
    const desiredRoles = new Map<string, string>(); // roleId → role namespace
    const desiredClaims = new Set<string>();
    for (const g of active) {
      for (const n of g.namespaces) desiredNamespaces.add(n.service);
      for (const gr of g.roles) {
        const keys = gr.role.claims.map((c) => c.claimKey);
        if (keys.length === 0) continue; // a role with no claims contributes nothing
        let ns: string;
        try {
          ns = roleNamespaceOf(keys);
        } catch {
          continue; // malformed role — never happens through RoleService, skip safely
        }
        desiredRoles.set(gr.role.id, ns);
      }
      for (const c of g.claims) desiredClaims.add(c.claimKey);
    }

    const applied = await this.prisma.$transaction(async (tx) => {
      // 1) Namespaces — reconcile first so roles/claims in a group-granted
      //    namespace are applicable in the same pass.
      const currentNamespaces = await tx.userNamespace.findMany({
        where: { userId },
        select: { id: true, service: true, assignedBy: true },
      });
      const namespacesAdded: string[] = [];
      const namespacesRemoved: string[] = [];
      for (const row of currentNamespaces) {
        if (row.assignedBy === 'group-rule' && !desiredNamespaces.has(row.service)) {
          await tx.userNamespace.delete({ where: { id: row.id } });
          namespacesRemoved.push(row.service);
        }
      }
      const held = new Set(currentNamespaces.filter((r) => r.assignedBy !== 'group-rule' || desiredNamespaces.has(r.service)).map((r) => r.service));
      for (const service of desiredNamespaces) {
        if (held.has(service)) continue;
        await tx.userNamespace.create({ data: { userId, service, assignedBy: 'group-rule' } });
        held.add(service);
        namespacesAdded.push(service);
      }

      // 2) Roles — only applicable when the user holds the role's namespace.
      const currentRoles = await tx.userRole.findMany({
        where: { userId },
        select: { id: true, roleId: true, assignedBy: true },
      });
      const rolesAdded: string[] = [];
      const rolesRemoved: string[] = [];
      const skippedRoles: string[] = [];
      const applicableRoles = new Map<string, string>();
      for (const [roleId, ns] of desiredRoles) {
        if (held.has(ns)) applicableRoles.set(roleId, ns);
        else skippedRoles.push(roleId);
      }
      for (const row of currentRoles) {
        if (row.assignedBy === 'group-rule' && !applicableRoles.has(row.roleId)) {
          await tx.userRole.delete({ where: { id: row.id } });
          rolesRemoved.push(row.roleId);
        }
      }
      const currentRoleIds = new Set(currentRoles.map((r) => r.roleId));
      for (const roleId of applicableRoles.keys()) {
        if (currentRoleIds.has(roleId)) continue; // admin-assigned rows are left alone
        await tx.userRole.create({ data: { userId, roleId, assignedBy: 'group-rule', reason: 'AD group rule' } });
        rolesAdded.push(roleId);
      }

      // 3) Claims — applicable when the user holds the claim's namespace.
      const applicableClaims = new Set<string>();
      const skippedClaims: string[] = [];
      for (const key of desiredClaims) {
        if (held.has(key.split('.')[0]!)) applicableClaims.add(key);
        else skippedClaims.push(key);
      }
      const currentGrants = await tx.grant.findMany({
        where: { userId },
        select: { id: true, claimKey: true, grantedBy: true },
      });
      const claimsAdded: string[] = [];
      const claimsRemoved: string[] = [];
      for (const row of currentGrants) {
        if (row.grantedBy === 'group-rule' && !applicableClaims.has(row.claimKey)) {
          await tx.grant.delete({ where: { id: row.id } });
          claimsRemoved.push(row.claimKey);
        }
      }
      const currentGrantKeys = new Set(currentGrants.map((g) => g.claimKey));
      for (const claimKey of applicableClaims) {
        if (currentGrantKeys.has(claimKey)) continue; // admin grant survives untouched
        await tx.grant.create({ data: { userId, claimKey, grantedBy: 'group-rule', reason: 'AD group rule' } });
        claimsAdded.push(claimKey);
      }

      return {
        namespacesAdded,
        namespacesRemoved,
        rolesAdded,
        rolesRemoved,
        claimsAdded,
        claimsRemoved,
        skippedRoles,
        skippedClaims,
      };
    });

    const changed =
      applied.namespacesAdded.length + applied.namespacesRemoved.length +
        applied.rolesAdded.length + applied.rolesRemoved.length +
        applied.claimsAdded.length + applied.claimsRemoved.length > 0;

    if (changed) {
      await this.broker
        .publish('iam.user.claims.updated', { sub: userId }, this.brokerIdpKey)
        .catch((err) => this.logger.warn(`iam.user.claims.updated publish failed: ${err}`));
    }

    if (changed || active.length > 0 || disabled.length > 0) {
      await this.securityEvents.record({
        type: 'group_rules_applied',
        userId,
        username,
        detail: {
          groups,
          matchedGroups: matched.map((g) => g.groupName),
          disabledGroups: disabled.map((g) => g.groupName),
          namespaces: { applied: applied.namespacesAdded, removed: applied.namespacesRemoved },
          roles: { applied: applied.rolesAdded, removed: applied.rolesRemoved },
          claims: { applied: applied.claimsAdded, removed: applied.claimsRemoved },
          ...(applied.skippedRoles.length > 0 ? { skippedRoles: applied.skippedRoles } : {}),
          ...(applied.skippedClaims.length > 0 ? { skippedNoNamespace: applied.skippedClaims } : {}),
        },
      });
    }

    return [...applied.claimsAdded];
  }

  // ── admin CRUD ────────────────────────────────────────────

  async listGroups(query: GetManyQueryType<'AdGroup'>): Promise<{ items: AdGroupView[]; totalCount: number }> {
    const args = buildFindManyArgs<'AdGroup'>(query, {
      searchableFields: ['groupName', 'groupKey'],
      sortableFields: ['id', 'groupName', 'groupKey', 'source', 'status', 'updatedAt'],
      defaultSortBy: 'groupName',
      defaultSortOrder: 'asc',
    });
    const [groups, totalCount] = await Promise.all([
      this.prisma.adGroup.findMany({
        ...args,
        include: {
          namespaces: { select: { service: true } },
          roles: { include: { role: { select: { id: true, name: true, claims: { select: { claimKey: true } } } } } },
          claims: { select: { claimKey: true } },
        },
      }),
      this.prisma.adGroup.count({ where: args.where }),
    ]);

    if (groups.length === 0) return { items: [], totalCount };
    const adGroupKeys = groups.filter((g) => g.source !== 'local').map((g) => g.groupKey);
    const localGroupIds = groups.filter((g) => g.source === 'local').map((g) => g.id);
    const [memberships, localCounts] = await Promise.all([
      adGroupKeys.length > 0
        ? this.prisma.userAdGroup.findMany({ where: { groupKey: { in: adGroupKeys } }, select: { groupKey: true } })
        : Promise.resolve([]),
      localGroupIds.length > 0
        ? this.prisma.localGroupMember.groupBy({
            by: ['adGroupId'],
            where: { adGroupId: { in: localGroupIds } },
            _count: { _all: true },
          })
        : Promise.resolve([]),
    ]);

    const memberCounts = new Map<string, number>();
    for (const m of memberships) {
      memberCounts.set(m.groupKey, (memberCounts.get(m.groupKey) ?? 0) + 1);
    }
    const localMemberCounts = new Map(localCounts.map((c) => [c.adGroupId, c._count._all]));

    const views = groups.map((g) =>
      this.toView(
        g,
        g.source === 'local' ? (localMemberCounts.get(g.id) ?? 0) : (memberCounts.get(g.groupKey) ?? 0),
      ),
    );
    return { items: views, totalCount };
  }

  private toView(
    g: {
      id: string;
      groupKey: string;
      groupName: string;
      source: string;
      status: string;
      updatedAt: Date;
      namespaces: Array<{ service: string }>;
      roles: Array<{ role: { id: string; name: string; claims: Array<{ claimKey: string }> } }>;
      claims: Array<{ claimKey: string }>;
    },
    memberCount: number,
  ): AdGroupView {
    const roles: AdGroupRoleView[] = g.roles
      .map((gr) => {
        const keys = gr.role.claims.map((c) => c.claimKey);
        let namespace = '';
        try {
          namespace = keys.length > 0 ? roleNamespaceOf(keys) : '';
        } catch {
          namespace = '';
        }
        return { id: gr.role.id, name: gr.role.name, namespace };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
    return {
      id: g.id,
      groupKey: g.groupKey,
      groupName: g.groupName,
      source: g.source === 'local' ? 'local' : 'ad',
      status: g.status === 'active' ? 'active' : 'disabled',
      namespaces: g.namespaces.map((n) => n.service).sort(),
      roles,
      claims: g.claims.map((c) => c.claimKey).sort(),
      memberCount,
      updatedAt: g.updatedAt,
    };
  }

  private async viewById(id: string): Promise<AdGroupView> {
    const g = await this.prisma.adGroup.findUnique({
      where: { id },
      include: {
        namespaces: { select: { service: true } },
        roles: { include: { role: { select: { id: true, name: true, claims: { select: { claimKey: true } } } } } },
        claims: { select: { claimKey: true } },
      },
    });
    if (!g) throw new ClaimNotFoundError(`group '${id}' not found`);
    const memberCount =
      g.source === 'local'
        ? await this.prisma.localGroupMember.count({ where: { adGroupId: g.id } })
        : await this.prisma.userAdGroup.count({ where: { groupKey: g.groupKey } });
    return this.toView(g, memberCount);
  }

  /**
   * Create a manual LOCAL group. The stored name is always postfixed
   * ' (local)' so it can never collide with an auto-provisioned AD group's CN
   * (the unique groupKey is computed from that postfixed name).
   */
  async createLocalGroup(name: string, createdBy: string): Promise<AdGroupView> {
    const fullName = localGroupName(name);
    if (!fullName) throw new ClaimValidationError('groupName is required');
    if (fullName.length > 200) {
      throw new ClaimValidationError('groupName must be 200 characters or fewer');
    }
    const parsed = parseAdGroup(fullName)!;
    const existing = await this.prisma.adGroup.findUnique({ where: { groupKey: parsed.groupKey } });
    if (existing) {
      throw new ClaimValidationError(`group '${fullName}' already exists`);
    }
    const created = await this.prisma.adGroup.create({
      data: {
        groupKey: parsed.groupKey,
        groupName: fullName,
        source: 'local',
        status: 'active',
        createdBy,
      },
    });
    return this.viewById(created.id);
  }

  /**
   * Pre-configure an AD group by CN (matched case-insensitively against
   * memberOf). Sync/login would auto-provision the same row on first sight;
   * this lets an admin attach rules before anyone logs in.
   */
  async createGroup(groupName: string, createdBy: string): Promise<AdGroupView> {
    const parsed = parseAdGroup(groupName);
    if (!parsed) throw new ClaimValidationError('groupName is required');
    if (parsed.groupName.length > 200) {
      throw new ClaimValidationError('groupName must be 200 characters or fewer');
    }
    const existing = await this.prisma.adGroup.findUnique({ where: { groupKey: parsed.groupKey } });
    if (existing) {
      throw new ClaimValidationError(`AD group '${parsed.groupName}' already exists`);
    }
    const created = await this.prisma.adGroup.create({
      data: {
        groupKey: parsed.groupKey,
        groupName: parsed.groupName,
        source: 'ad',
        status: 'active',
        createdBy,
      },
    });
    return this.viewById(created.id);
  }

  async updateGroup(
    id: string,
    patch: {
      status?: unknown;
      namespaces?: unknown;
      roleIds?: unknown;
      claimKeys?: unknown;
    },
  ): Promise<AdGroupView> {
    const group = await this.prisma.adGroup.findUnique({ where: { id } });
    if (!group) throw new ClaimNotFoundError(`group '${id}' not found`);

    const status =
      patch.status === undefined ? group.status : patch.status === 'active' || patch.status === 'disabled'
        ? patch.status
        : (() => {
            throw new ClaimValidationError("status must be 'active' or 'disabled'");
          })();

    let namespaceList: string[] | undefined;
    if (patch.namespaces !== undefined) {
      if (!Array.isArray(patch.namespaces) || patch.namespaces.some((s) => typeof s !== 'string' || !s.trim())) {
        throw new ClaimValidationError('namespaces must be an array of non-empty strings');
      }
      namespaceList = [...new Set(patch.namespaces.map((s) => (s as string).trim()))];
      await assertKnownNamespaces(this.prisma, namespaceList);
    }

    let roleIdList: string[] | undefined;
    if (patch.roleIds !== undefined) {
      if (!Array.isArray(patch.roleIds) || patch.roleIds.some((r) => typeof r !== 'string' || !r.trim())) {
        throw new ClaimValidationError('roleIds must be an array of role ids');
      }
      roleIdList = [...new Set(patch.roleIds.map((r) => (r as string).trim()))];
      const found = await this.prisma.role.findMany({ where: { id: { in: roleIdList } }, select: { id: true } });
      const foundIds = new Set(found.map((r) => r.id));
      const missing = roleIdList.filter((r) => !foundIds.has(r));
      if (missing.length > 0) throw new ClaimValidationError(`unknown role(s): ${missing.join(', ')}`);
    }

    let claimKeyList: string[] | undefined;
    if (patch.claimKeys !== undefined) {
      if (!Array.isArray(patch.claimKeys) || patch.claimKeys.some((c) => typeof c !== 'string' || !c.trim())) {
        throw new ClaimValidationError('claimKeys must be an array of claim keys');
      }
      claimKeyList = [...new Set(patch.claimKeys.map((c) => (c as string).trim()))];
      for (const key of claimKeyList) await assertGrantable(this.prisma, key);
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.adGroup.update({ where: { id }, data: { status } });

      if (namespaceList !== undefined) {
        await tx.adGroupNamespace.deleteMany({ where: { adGroupId: id, service: { notIn: namespaceList } } });
        const existing = await tx.adGroupNamespace.findMany({ where: { adGroupId: id }, select: { service: true } });
        const have = new Set(existing.map((e) => e.service));
        for (const service of namespaceList) {
          if (!have.has(service)) await tx.adGroupNamespace.create({ data: { adGroupId: id, service } });
        }
      }

      if (roleIdList !== undefined) {
        await tx.adGroupRole.deleteMany({ where: { adGroupId: id, roleId: { notIn: roleIdList } } });
        const existing = await tx.adGroupRole.findMany({ where: { adGroupId: id }, select: { roleId: true } });
        const have = new Set(existing.map((e) => e.roleId));
        for (const roleId of roleIdList) {
          if (!have.has(roleId)) await tx.adGroupRole.create({ data: { adGroupId: id, roleId } });
        }
      }

      if (claimKeyList !== undefined) {
        await tx.adGroupClaim.deleteMany({ where: { adGroupId: id, claimKey: { notIn: claimKeyList } } });
        const existing = await tx.adGroupClaim.findMany({ where: { adGroupId: id }, select: { claimKey: true } });
        const have = new Set(existing.map((e) => e.claimKey));
        for (const claimKey of claimKeyList) {
          if (!have.has(claimKey)) await tx.adGroupClaim.create({ data: { adGroupId: id, claimKey } });
        }
      }
    });

    if (group.source === 'local') {
      await this.reapplyLocalGroupMembers(id);
    } else {
      await this.reapplyAdGroupMembers(group.groupKey);
    }
    return this.viewById(id);
  }

  /** Re-apply group rules to every member of a LOCAL group (after a rule edit). */
  private async reapplyLocalGroupMembers(groupId: string): Promise<void> {
    const members = await this.prisma.localGroupMember.findMany({
      where: { adGroupId: groupId },
      select: { user: { select: { id: true, username: true } } },
    });
    for (const m of members) {
      try {
        await this.reconcileUserGroups(m.user.id, m.user.username);
      } catch (err) {
        this.logger.warn(`group rules re-apply failed for '${m.user.username}': ${String(err)}`);
      }
    }
  }

  /**
   * Re-apply group rules to every observed member of an AD group after a
   * rule edit (namespace/role/claim or status). Membership comes from the
   * UserAdGroup rows recorded at login/sync; users never seen yet have no
   * rows and pick the rules up at their next login/sync as usual.
   */
  private async reapplyAdGroupMembers(groupKey: string): Promise<void> {
    const members = await this.prisma.userAdGroup.findMany({
      where: { groupKey },
      select: { user: { select: { id: true, username: true } } },
    });
    for (const m of members) {
      try {
        await this.reconcileUserGroups(m.user.id, m.user.username);
      } catch (err) {
        this.logger.warn(`group rules re-apply failed for '${m.user.username}': ${String(err)}`);
      }
    }
  }

  async deleteGroup(id: string): Promise<void> {
    const group = await this.prisma.adGroup.findUnique({ where: { id }, select: { id: true, source: true } });
    if (!group) throw new ClaimNotFoundError(`group '${id}' not found`);
    if (group.source === 'ad') {
      throw new ClaimValidationError('AD groups are provisioned from the directory — disable the group instead of deleting it');
    }
    await this.prisma.adGroup.delete({ where: { id } });
  }

  async groupMembers(id: string): Promise<{
    groupId: string;
    groupKey: string;
    groupName: string;
    source: 'ad' | 'local';
    members: AdGroupMember[];
  }> {
    const group = await this.prisma.adGroup.findUnique({ where: { id } });
    if (!group) throw new ClaimNotFoundError(`group '${id}' not found`);
    const source: 'ad' | 'local' = group.source === 'local' ? 'local' : 'ad';
    let members: AdGroupMember[];
    if (source === 'local') {
      const rows = await this.prisma.localGroupMember.findMany({
        where: { adGroupId: group.id },
        select: {
          addedAt: true,
          user: {
            select: { id: true, username: true, displayName: true, email: true, status: true, adEnabled: true },
          },
        },
      });
      members = rows
        .map((r) => ({ ...r.user, seenAt: r.addedAt }))
        .sort((a, b) => a.username.localeCompare(b.username));
    } else {
      const rows = await this.prisma.userAdGroup.findMany({
        where: { groupKey: group.groupKey },
        select: {
          seenAt: true,
          user: {
            select: { id: true, username: true, displayName: true, email: true, status: true, adEnabled: true },
          },
        },
      });
      members = rows
        .map((r) => ({ ...r.user, seenAt: r.seenAt }))
        .sort((a, b) => a.username.localeCompare(b.username));
    }
    return { groupId: group.id, groupKey: group.groupKey, groupName: group.groupName, source, members };
  }

  /** Add a user to a LOCAL group and re-apply their group rules immediately. */
  async addLocalMember(
    groupId: string,
    userId: string,
    addedBy: string,
  ): Promise<{ groupId: string; userId: string; added: boolean }> {
    const [group, user] = await Promise.all([
      this.prisma.adGroup.findUnique({ where: { id: groupId }, select: { id: true, source: true } }),
      this.prisma.user.findUnique({ where: { id: userId }, select: { id: true, username: true } }),
    ]);
    if (!group) throw new ClaimNotFoundError(`group '${groupId}' not found`);
    if (group.source !== 'local') {
      throw new ClaimValidationError('membership of AD groups is synced from the directory — only local groups have manual members');
    }
    if (!user) throw new ClaimNotFoundError(`user '${userId}' not found`);
    const existing = await this.prisma.localGroupMember.findUnique({
      where: { adGroupId_userId: { adGroupId: groupId, userId } },
    });
    if (!existing) {
      await this.prisma.localGroupMember.create({
        data: { adGroupId: groupId, userId, addedBy },
      });
    }
    await this.reconcileUserGroups(user.id, user.username);
    return { groupId, userId, added: !existing };
  }

  /** Remove a user from a LOCAL group and re-apply their group rules immediately. */
  async removeLocalMember(groupId: string, userId: string): Promise<void> {
    const group = await this.prisma.adGroup.findUnique({ where: { id: groupId }, select: { id: true, source: true } });
    if (!group) throw new ClaimNotFoundError(`group '${groupId}' not found`);
    if (group.source !== 'local') {
      throw new ClaimValidationError('membership of AD groups is synced from the directory — only local groups have manual members');
    }
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true, username: true } });
    if (!user) throw new ClaimNotFoundError(`user '${userId}' not found`);
    await this.prisma.localGroupMember.deleteMany({ where: { adGroupId: groupId, userId } });
    await this.reconcileUserGroups(user.id, user.username);
  }
}
