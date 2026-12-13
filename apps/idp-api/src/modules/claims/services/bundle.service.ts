import { Inject, Injectable, Logger } from '@nestjs/common';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';
import { BrokerService } from '#common/infrastructure/broker/broker.service.js';
import { BROKER_IDP_KEY } from '#common/infrastructure/broker/broker.module.js';
import { parseClaimKey } from '#common/utils/claims.js';
import { ClaimNotFoundError, ClaimValidationError } from './claim-errors.js';

/**
 * Claim bundles (docs/04): named, reusable collections of claim keys.
 * Assigning a bundle to a user makes every key in it travel in that user's
 * tokens — WITHOUT writing per-user Grant rows. The union happens at mint
 * time (claims.service.ts claimsGetForUser), so editing a bundle's
 * membership re-propagates to every holder on their next token.
 *
 * Write rules mirror the direct-grant path:
 * - claim keys are validated with the SAME catalog rules (a full key must
 *   be an approved catalog leaf; shorter keys are wildcard grants) so a
 *   bundle can never smuggle in a key a direct grant would reject.
 * - every bundle edit publishes iam.user.claims.updated for each holder,
 *   so services flush cached profiles immediately.
 */

export interface BundleView {
  id: string;
  name: string;
  description: string | null;
  claims: string[];
  userCount: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface BundleValidationResult {
  ok: boolean;
  reason?: string;
}

const NAME_RE = /^[a-z0-9][a-z0-9_-]{1,49}$/;

@Injectable()
export class BundleService {
  private readonly logger = new Logger(BundleService.name);

  constructor(
    private readonly prisma: PrismaProvider,
    private readonly broker: BrokerService,
    @Inject(BROKER_IDP_KEY) private readonly brokerIdpKey: string,
  ) {}

  // ── read ──────────────────────────────────────────────────

  /** All bundles with their claim sets and holder counts. */
  async listBundles(): Promise<BundleView[]> {
    const bundles = await this.prisma.claimBundle.findMany({
      orderBy: { name: 'asc' },
      include: {
        claims: { select: { claimKey: true } },
        _count: { select: { users: true } },
      },
    });
    return bundles.map((b) => ({
      id: b.id,
      name: b.name,
      description: b.description,
      claims: b.claims.map((c) => c.claimKey).sort(),
      userCount: b._count.users,
      createdAt: b.createdAt,
      updatedAt: b.updatedAt,
    }));
  }

  async getBundle(id: string): Promise<BundleView> {
    const b = await this.prisma.claimBundle.findUnique({
      where: { id },
      include: { claims: { select: { claimKey: true } }, _count: { select: { users: true } } },
    });
    if (!b) throw new ClaimNotFoundError(`bundle '${id}' not found`);
    return {
      id: b.id,
      name: b.name,
      description: b.description,
      claims: b.claims.map((c) => c.claimKey).sort(),
      userCount: b._count.users,
      createdAt: b.createdAt,
      updatedAt: b.updatedAt,
    };
  }

  /**
   * The claim keys a user's bundles contribute — the mint-time union source
   * (claimsGetForUser) and the /svc view. Direct grants are NOT included;
   * callers union the two.
   */
  async bundleKeysForUser(userId: string): Promise<string[]> {
    const rows = await this.prisma.userClaimBundle.findMany({
      where: { userId },
      include: { bundle: { include: { claims: { select: { claimKey: true } } } } },
    });
    const keys = new Set<string>();
    for (const row of rows) for (const c of row.bundle.claims) keys.add(c.claimKey);
    return [...keys].sort();
  }

  /** Which bundles a user holds, for the console's per-user view. */
  async bundlesForUser(userId: string): Promise<Array<{ id: string; name: string; claims: string[] }>> {
    const rows = await this.prisma.userClaimBundle.findMany({
      where: { userId },
      include: { bundle: { include: { claims: { select: { claimKey: true } } } } },
    });
    return rows.map((r) => ({
      id: r.bundleId,
      name: r.bundle.name,
      claims: r.bundle.claims.map((c) => c.claimKey).sort(),
    }));
  }

  // ── bundle CRUD ───────────────────────────────────────────

  async createBundle(
    name: string,
    claimKeys: string[],
    by: string,
    description?: string,
  ): Promise<BundleView> {
    this.assertBundleName(name);
    const claims = [...new Set(claimKeys.map((k) => k.trim()).filter(Boolean))];
    if (claims.length === 0) throw new ClaimValidationError('a bundle needs at least one claim key');
    for (const key of claims) await this.assertBundleClaim(key);

    const existing = await this.prisma.claimBundle.findUnique({ where: { name } });
    if (existing) throw new ClaimValidationError(`bundle name '${name}' is already taken`);

    const created = await this.prisma.claimBundle.create({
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
   * Replace a bundle's claim set (its name too if given). Every holder's
   * effective claims change with their NEXT token — no per-user rows exist,
   * so there is nothing else to update. Publishes claims-updated per holder.
   */
  async updateBundle(
    id: string,
    payload: { name?: string; description?: string | null; claimKeys?: string[] },
    by: string,
  ): Promise<BundleView> {
    const bundle = await this.prisma.claimBundle.findUnique({ where: { id }, include: { claims: true } });
    if (!bundle) throw new ClaimNotFoundError(`bundle '${id}' not found`);

    let claims = bundle.claims.map((c) => c.claimKey);
    if (payload.claimKeys !== undefined) {
      claims = [...new Set(payload.claimKeys.map((k) => k.trim()).filter(Boolean))];
      if (claims.length === 0) throw new ClaimValidationError('a bundle needs at least one claim key');
      for (const key of claims) await this.assertBundleClaim(key);
    }

    let name = bundle.name;
    if (payload.name !== undefined && payload.name !== bundle.name) {
      this.assertBundleName(payload.name);
      const taken = await this.prisma.claimBundle.findUnique({ where: { name: payload.name } });
      if (taken) throw new ClaimValidationError(`bundle name '${payload.name}' is already taken`);
      name = payload.name;
    }

    // Membership rewrite in one transaction: delete-then-create is simplest
    // and the table is small (a bundle holds a handful of keys).
    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.claimBundleClaim.deleteMany({ where: { bundleId: id } });
      return tx.claimBundle.update({
        where: { id },
        data: {
          name,
          description: payload.description === undefined ? bundle.description : payload.description,
          claims: { create: claims.map((claimKey) => ({ claimKey, addedBy: by })) },
        },
        include: { claims: { select: { claimKey: true } }, _count: { select: { users: true } } },
      });
    });

    const view = this.toView(updated);
    await this.notifyHolders(id);
    return view;
  }

  /** Deleting a bundle drops the assignment rows with it (FK cascade) —
   *  holders simply lose the bundle's keys; nothing else changes. */
  async deleteBundle(id: string): Promise<void> {
    const bundle = await this.prisma.claimBundle.findUnique({ where: { id } });
    if (!bundle) throw new ClaimNotFoundError(`bundle '${id}' not found`);
    await this.notifyHolders(id); // before the rows vanish: holders lose keys
    await this.prisma.claimBundle.delete({ where: { id } });
  }

  // ── assignment ────────────────────────────────────────────

  /** Distinct namespaces a bundle's claim set draws from — every key's
   *  first segment, whatever its level (service / controller / action). */
  private bundleNamespaces(claimKeys: string[]): string[] {
    return [...new Set(claimKeys.map((k) => k.split('.')[0]!))].sort();
  }

  /** Assign a bundle to many users. Per-user failures are reported, not
   *  thrown (same contract as claimsBulkGrant) — one bad id must not
   *  discard the batch.
   *
   *  Namespace gate (docs/06): a user may only receive a bundle if they
   *  hold EVERY namespace its claim set draws from — the bundle counterpart
   *  of the per-claim membership gate. Without it, a bundle with keys in
   *  hr+sales could be assigned to an hr-only user: the sales half would be
   *  dead weight (claimsGetForUser drops non-member keys at mint), so it is
   *  refused loudly here instead. Editing a bundle later may widen its
   *  namespace set beyond a holder's memberships — those new keys simply
   *  don't travel for that holder (mint filter) until they are assigned the
   *  namespace; existing assignments are never retroactively revoked. */
  async assignBundle(
    bundleId: string,
    userIds: string[],
    by: string,
    reason?: string,
  ): Promise<{
    assigned: number;
    /** Which ids actually got the bundle — the UI marks them as holders. */
    assignedIds: string[];
    skipped: Array<{ userId: string; reason: string }>;
  }> {
    const bundle = await this.prisma.claimBundle.findUnique({
      where: { id: bundleId },
      include: { claims: { select: { claimKey: true } } },
    });
    if (!bundle) throw new ClaimNotFoundError(`bundle '${bundleId}' not found`);

    const unique = [...new Set(userIds.filter((id) => typeof id === 'string' && id.trim()))];
    if (unique.length === 0) throw new ClaimValidationError('userIds must not be empty');

    const users = await this.prisma.user.findMany({ where: { id: { in: unique } }, select: { id: true, status: true } });
    const byId = new Map(users.map((u) => [u.id, u]));

    // Membership gate for the batch — one query, not N (same shape as
    // claimsBulkGrant): rows for THIS bundle's namespaces only, then the
    // per-user diff decides who is missing what.
    const needed = this.bundleNamespaces(bundle.claims.map((c) => c.claimKey));
    const memberships = needed.length
      ? await this.prisma.userNamespace.findMany({
          where: { userId: { in: unique }, service: { in: needed } },
          select: { userId: true, service: true },
        })
      : [];
    const heldByUser = new Map<string, Set<string>>();
    for (const m of memberships) {
      let set = heldByUser.get(m.userId);
      if (!set) {
        set = new Set();
        heldByUser.set(m.userId, set);
      }
      set.add(m.service);
    }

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
      const held = heldByUser.get(userId) ?? new Set<string>();
      const missing = needed.filter((ns) => !held.has(ns));
      if (missing.length > 0) {
        skipped.push({
          userId,
          reason: `user does not hold the bundle's namespace(s): ${missing.join(', ')} — assign the namespace(s) first`,
        });
        continue;
      }
      const already = await this.prisma.userClaimBundle.findUnique({
        where: { userId_bundleId: { userId, bundleId } },
      });
      if (already) {
        skipped.push({ userId, reason: 'already assigned' });
        continue;
      }
      await this.prisma.userClaimBundle.create({
        data: { userId, bundleId, assignedBy: by, reason: reason ?? null },
      });
      assigned.push(userId);
    }

    for (const userId of assigned) await this.notifyClaimsUpdated(userId);
    return { assigned: assigned.length, assignedIds: assigned, skipped };
  }

  /** Remove ONE user's assignment. The user keeps any direct grants. */
  async unassignBundle(bundleId: string, userId: string): Promise<void> {
    const existing = await this.prisma.userClaimBundle.findUnique({
      where: { userId_bundleId: { userId, bundleId } },
    });
    if (!existing) throw new ClaimNotFoundError(`user '${userId}' does not hold bundle '${bundleId}'`);
    await this.prisma.userClaimBundle.delete({ where: { userId_bundleId: { userId, bundleId } } });
    await this.notifyClaimsUpdated(userId);
  }

  // ── internals ─────────────────────────────────────────────

  private toView(b: {
    id: string;
    name: string;
    description: string | null;
    createdAt: Date;
    updatedAt: Date;
    claims: Array<{ claimKey: string }>;
    _count: { users: number };
  }): BundleView {
    return {
      id: b.id,
      name: b.name,
      description: b.description,
      claims: b.claims.map((c) => c.claimKey).sort(),
      userCount: b._count.users,
      createdAt: b.createdAt,
      updatedAt: b.updatedAt,
    };
  }

  private assertBundleName(name: string): void {
    if (!NAME_RE.test(name)) {
      throw new ClaimValidationError('bundle name: 2-50 chars, start with a letter/digit, then letters/digits/_/- (lowercase)');
    }
  }

  /** Same catalog rules as a direct grant — bundles cannot smuggle a key
   *  the grant path would reject (retired / not-in-catalog full keys are
   *  refused; shorter keys are wildcard grants and must at least exist in
   *  the catalog under their service[/controller]). */
  private async assertBundleClaim(claimKey: string): Promise<void> {
    const parsed = parseClaimKey(claimKey);
    if (!parsed) {
      throw new ClaimValidationError(
        `invalid claim key '${claimKey}' — expected service[.controller[.action]], 1-3 lowercase dot-separated segments`,
      );
    }
    if (parsed.action) {
      const entry = await this.prisma.claimCatalogEntry.findUnique({ where: { key: claimKey } });
      if (entry?.status === 'retired') {
        throw new ClaimValidationError(`claim '${claimKey}' is retired — it cannot enter a bundle`);
      }
      if (!entry) {
        throw new ClaimValidationError(`claim '${claimKey}' is not in the catalog — no service has declared it`);
      }
    } else if (parsed.controller) {
      const exists = await this.prisma.claimCatalogEntry.findFirst({
        where: { service: parsed.service, controller: parsed.controller },
      });
      if (!exists) throw new ClaimValidationError(`controller '${claimKey}' is not in the catalog`);
    } else {
      const exists = await this.prisma.claimCatalogEntry.findFirst({ where: { service: parsed.service } });
      if (!exists) throw new ClaimValidationError(`service '${claimKey}' is not in the catalog`);
    }
  }

  private async notifyHolders(bundleId: string): Promise<void> {
    const holders = await this.prisma.userClaimBundle.findMany({
      where: { bundleId },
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
