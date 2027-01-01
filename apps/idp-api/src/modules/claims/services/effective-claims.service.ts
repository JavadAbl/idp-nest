import { Injectable } from '@nestjs/common';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';
import { reduceClaims } from '#common/utils/claims.js';
import { ClaimsServiceContract } from '../contracts/claims-service.contract.js';

/**
 * Effective-permissions view (docs/04): every independent claim contribution
 * for a user, joined with its catalog status (approved/retired/pending/absent)
 * and its direct, role, group-claim, or group-role source identity. Legacy
 * svc:<clientId> direct rows remain visible for audit.
 *
 * This is read-only aggregation over the source tables the login path uses.
 * Group claims and roles are resolved from active memberships instead of
 * being copied into the user's direct grant or role rows.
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
  constructor(
    private readonly prisma: PrismaProvider,
    private readonly claimsService: ClaimsServiceContract,
  ) {}

  async effectiveClaimsForUser(userId: string): Promise<{
    user: { id: string; username: string; source: string; status: string } | null;
    directClaims: string[];
    grants: Array<{
      claimKey: string;
      grantedBy: string;
      sourceType: 'direct' | 'role' | 'group-claim' | 'group-role';
      sourceId: string;
      sourceName: string;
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
    if (!user) return { user: null, directClaims: [], grants: [], reducedClaims: [], synthesizedClaims: [] };

    const [contributions, directClaims] = await Promise.all([
      this.claimsService.claimsGetSourcesForUser(userId),
      this.claimsService.claimsListForUser(userId),
    ]);
    const all = contributions.map((contribution) => ({
      ...contribution,
      provenance:
        contribution.sourceType === 'role'
          ? ('role' as const)
          : contribution.sourceType === 'direct'
            ? contribution.grantedBy.startsWith('svc:')
              ? ('broker' as const)
              : ('admin' as const)
            : ('group-rule' as const),
    }));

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
      directClaims,
      grants: all.map((g) => ({
        claimKey: g.claimKey,
        grantedBy: g.grantedBy,
        sourceType: g.sourceType,
        sourceId: g.sourceId,
        sourceName: g.sourceName,
        reason: g.reason,
        createdAt: g.createdAt,
        provenance: g.provenance,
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
