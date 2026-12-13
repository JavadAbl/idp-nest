import { Injectable } from '@nestjs/common';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';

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
      provenance: 'admin' | 'group-rule' | 'broker' | 'bundle';
      catalogStatus: 'approved' | 'pending' | 'retired' | 'absent';
    }>;
  }> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, username: true, source: true, status: true },
    });
    if (!user) return { user: null, grants: [] };

    const grants = await this.prisma.grant.findMany({
      where: { userId },
      orderBy: { claimKey: 'asc' },
    });

    // Bundle-assigned keys sit beside direct grants with provenance 'bundle'
    // (docs/04): a curated collection assigned once to many users. They are
    // NOT grant rows — the bundle is the source, so the console must show
    // them for the effective view to match what tokens actually carry.
    const bundleRows = await this.prisma.userClaimBundle.findMany({
      where: { userId },
      include: { bundle: { include: { claims: { select: { claimKey: true } } } } },
    });
    const bundleGranted = bundleRows.flatMap((r) =>
      r.bundle.claims.map((c) => ({
        claimKey: c.claimKey,
        grantedBy: `bundle:${r.bundle.name}`,
        reason: null as string | null,
        createdAt: r.assignedAt,
      })),
    );

    const all = [...grants, ...bundleGranted].sort((a, b) => a.claimKey.localeCompare(b.claimKey));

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

    const provenanceOf = (g: { grantedBy: string }): 'admin' | 'group-rule' | 'broker' | 'bundle' =>
      g.grantedBy === 'group-rule'
        ? 'group-rule'
        : g.grantedBy.startsWith('bundle:')
          ? 'bundle'
          : g.grantedBy.startsWith('svc:')
            ? 'broker'
            : 'admin';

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
    };
  }
}
