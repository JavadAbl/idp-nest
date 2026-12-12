import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';
import { SecurityEventService } from './security-event.service.js';
import { isValidClaimKey } from '#common/utils/claims.js';

/**
 * AD group → claim mapping rules (docs/03).
 *
 * On every successful AD login, applyGroupsForUser:
 *  1. matches the login's groups against the rule table (CN extracted from
 *     DNs, case-insensitive),
 *  2. upserts a grant per match (provenance 'group-rule'),
 *  3. removes this user's previous 'group-rule' grants that no longer match
 *     (leaving admin/manual grants untouched).
 *
 * Result: group membership in the directory IS the authorization state at
 * the next token mint — no manual grant bookkeeping for directory-driven
 * access.
 */
@Injectable()
export class GroupClaimService {
  private readonly logger = new Logger(GroupClaimService.name);

  constructor(
    private readonly prisma: PrismaProvider,
    private readonly securityEvents: SecurityEventService,
  ) {}

  /** AD group names/DNs matching a rule's groupName (CN compare, case-insensitive). */
  private static cnOf(group: string): string {
    const dn = group.match(/^cn=([^,]+)/i);
    return (dn ? dn[1] : group).trim().toLowerCase();
  }

  async applyGroupsForUser(userId: string, username: string, groups: string[]): Promise<string[]> {
    const rules = await this.prisma.groupClaimRule.findMany();
    const matched = rules.filter((r) =>
      groups.some((g) => GroupClaimService.cnOf(g) === r.groupName.toLowerCase()),
    );

    // Namespace-membership gate (docs/06): a group rule may only grant
    // claims in namespaces the user holds. Non-member matches are skipped
    // (and reported below) — the alternative, granting them anyway, would
    // silently dead-end: claimsGetForUser filters non-member claims at mint
    // time, so the row would exist but never travel.
    const held = new Set(
      (
        await this.prisma.userNamespace.findMany({
          where: { userId },
          select: { service: true },
        })
      ).map((r) => r.service),
    );
    const applicable = matched.filter((r) => held.has(r.claimKey.split('.')[0]!));
    const skippedForMembership = matched.filter((r) => !applicable.includes(r));

    const matchedKeys = new Set(applicable.map((r) => r.claimKey));

    // Upsert grants for matches; drop stale auto-grants. Grants applied via
    // a rule carry provenance 'group-rule' — admin/manual grants are never
    // touched by this sync.
    for (const rule of applicable) {
      await this.prisma.grant.upsert({
        where: { userId_claimKey: { userId, claimKey: rule.claimKey } },
        update: {},
        create: { userId, claimKey: rule.claimKey, grantedBy: 'group-rule' },
      });
    }
    const previous = await this.prisma.grant.findMany({
      where: { userId, grantedBy: 'group-rule' },
    });
    const stale = previous.filter((g) => !matchedKeys.has(g.claimKey));
    for (const grant of stale) {
      await this.prisma.grant.delete({ where: { id: grant.id } });
    }

    if (applicable.length > 0 || stale.length > 0) {
      await this.securityEvents.record({
        type: 'group_rules_applied',
        userId,
        username,
        detail: {
          groups,
          applied: applicable.map((r) => r.claimKey),
          removed: stale.map((g) => g.claimKey),
          ...(skippedForMembership.length > 0
            ? { skippedNoNamespace: skippedForMembership.map((r) => r.claimKey) }
            : {}),
        },
      });
    }
    return [...matchedKeys];
  }

  // ── admin CRUD ─────────────────────────────────────────────

  async rulesList() {
    return this.prisma.groupClaimRule.findMany({ orderBy: [{ groupName: 'asc' }, { claimKey: 'asc' }] });
  }

  async ruleCreate(groupName: string, claimKey: string, approvedBy: string) {
    // Validation failures are the admin's typo, not a server fault — 400s
    // with a message (they used to escape as bare 500s via raw Error throws).
    if (!groupName.trim()) throw new BadRequestException('groupName is required');
    if (!isValidClaimKey(claimKey))
      throw new BadRequestException(
        `invalid claim key '${claimKey}' — expected service[.controller[.action]], 2-3 lowercase dot-separated segments`,
      );
    return this.prisma.groupClaimRule.upsert({
      where: { groupName_claimKey: { groupName: groupName.trim(), claimKey } },
      update: { approvedBy },
      create: { groupName: groupName.trim(), claimKey, approvedBy },
    });
  }

  async ruleDelete(id: string): Promise<void> {
    // Unknown id → 404 (dead reference), not a Prisma P2025 bubbling up as 500.
    try {
      await this.prisma.groupClaimRule.delete({ where: { id } });
    } catch (err) {
      if ((err as { code?: string }).code === 'P2025') {
        throw new NotFoundException(`unknown group rule '${id}'`);
      }
      throw err;
    }
  }
}
