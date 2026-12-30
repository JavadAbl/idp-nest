import { Injectable } from '@nestjs/common';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';
import { reduceClaims } from '#common/utils/claims.js';

/**
 * Effective-permissions view (docs/04, admin UI Phase 2):
 * every grant of a user, joined with its catalog status (approved/retired/
 * pending/absent) and grouped by provenance — admin-granted, group-rule
 * (AD-driven), or svc:<service> (LEGACY: services may no longer grant, so
 * these rows only exist from before the console-only policy; kept for audit
 * and surfaced as "service (legacy)" in the console).
 *
 * This is read-only aggregation over the same tables the login path uses;
 * the "effective" part comes from the grant rows themselves (group rules
 * are applied at every AD login, so the rows ARE current directory state).
 *
 * `reducedClaims` is the user-wide CANONICAL reduced union of the user's
 * effective grants (docs/04 claims reduction): complete controllers collapse
 * to `service.controller` and complete services to `service`. It is computed
 * over ALL held grants — NOT a next-token preview: actual minting additionally
 * filters by active namespace membership and the token's audience/requested
 * scopes (`claimsGetForUser`). `synthesizedClaims` lists reduced claims that
 * are NOT stored verbatim — they exist only because leaf grants complete a
 * catalog node, so the console can surface the expanded coverage.
 */
@Injectable()
export class EffectiveClaimsService {
  constructor(private readonly prisma: PrismaProvider) {}

  async effectiveClaimsForUser(userId: string): Promise<{
    user: { id: string; username: string; source: string; status: string } | null;
    grants: Array<{
      claimKey: string;
      grantedBy: string;
      reason: string | null;
      createdAt: Date;
      provenance: 'admin' | 'group-rule' | 'broker' | 'role';
      catalogStatus: 'approved' | 'pending' | 'retired' | 'absent';
    }>;
    reducedClaims: string[];
    synthesizedClaims: string[];
  }> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, username: true, source: true, status: true },
    });
    if (!user) return { user: null, grants: [], reducedClaims: [], synthesizedClaims: [] };

    const grants = await this.prisma.grant.findMany({
      where: { userId },
      orderBy: { claimKey: 'asc' },
    });

    // Role-assigned keys sit beside direct grants with provenance 'role'
    // (docs/04): a curated collection assigned once to many users. They are
    // NOT grant rows — the role is the source, so the console must show
    // them for the effective view to match what tokens actually carry.
    const roleRows = await this.prisma.userRole.findMany({
      where: { userId },
      include: { role: { include: { claims: { select: { claimKey: true } } } } },
    });
    const roleGranted = roleRows.flatMap((r) =>
      r.role.claims.map((c) => ({
        claimKey: c.claimKey,
        grantedBy: `role:${r.role.name}`,
        reason: null as string | null,
        createdAt: r.assignedAt,
      })),
    );

    const all = [...grants, ...roleGranted].sort((a, b) => a.claimKey.localeCompare(b.claimKey));

    // One catalog lookup per distinct FULL key (service.controller.action);
    // namespace grants (service / service.controller) have no catalog row by
    // design — mark them 'absent' but the UI treats <3-segment keys as
    // wildcard grants where that is not a warning.
    const fullKeys = all.map((g) => g.claimKey).filter((k) => k.split('.').length === 3);
    const entries = await this.prisma.claimCatalogEntry.findMany({
      where: { key: { in: fullKeys } },
      select: { key: true, status: true },
    });
    const statusByKey = new Map(entries.map((e) => [e.key, e.status]));

    const provenanceOf = (g: { grantedBy: string }): 'admin' | 'group-rule' | 'broker' | 'role' =>
      g.grantedBy === 'group-rule'
        ? 'group-rule'
        : g.grantedBy.startsWith('role:')
          ? 'role'
          : g.grantedBy.startsWith('svc:')
            ? 'broker'
            : 'admin';

    // reducedClaims = the user-wide canonical reduced union of all held
    // grants (same reduceClaims as claimsGetForUser, judged against approved
    // catalog leaves) — NOT token-specific: minting further filters by active
    // namespace membership + audience/requested scopes. synthesizedClaims =
    // reduced claims that are NOT stored verbatim (a wildcard born from
    // complete leaf coverage) — the console surfaces them so admins SEE the
    // expanded coverage.
    const services = [...new Set(all.map((g) => g.claimKey.split('.')[0]!))];
    const catalogLeaves =
      services.length > 0
        ? await this.prisma.claimCatalogEntry.findMany({
            where: { service: { in: services }, status: 'approved' },
            select: { service: true, controller: true, action: true },
          })
        : [];
    const reducedClaims = reduceClaims(
      all.map((g) => g.claimKey),
      catalogLeaves,
    );
    const storedKeys = new Set(all.map((g) => g.claimKey));
    const synthesizedClaims = reducedClaims.filter((key) => !storedKeys.has(key));

    return {
      user,
      grants: all.map((g) => ({
        claimKey: g.claimKey,
        grantedBy: g.grantedBy,
        reason: g.reason,
        createdAt: g.createdAt,
        provenance: provenanceOf(g),
        catalogStatus: (statusByKey.get(g.claimKey) ?? 'absent') as
          | 'approved'
          | 'pending'
          | 'retired'
          | 'absent',
      })),
      reducedClaims,
      synthesizedClaims,
    };
  }
}
