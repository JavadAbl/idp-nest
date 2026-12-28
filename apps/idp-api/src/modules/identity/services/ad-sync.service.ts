import { ConflictException, Injectable, Logger, OnApplicationBootstrap, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';
import { RedisLockService } from '#common/infrastructure/redis/redis-lock.service.js';
import { SecurityEventService } from '#modules/security/services/security-event.service.js';
import { AdIdentitySource } from '../providers/ad-identity-source.provider.js';
import { AdDirectoryUser } from '../contracts/identity-source.contract.js';
import { LdapConfigs } from '#common/config/configs/ldap.config.js';
import { Configs } from '#common/config/config.type.js';
import { AdGroupService } from '#modules/security/services/ad-group.service.js';
import { parseAdGroups } from '#common/utils/ad-group.js';

export type AdSyncTrigger = 'manual' | 'schedule' | 'startup';

export interface AdSyncSummary {
  runId: string;
  trigger: AdSyncTrigger;
  created: number;
  updated: number;
  disabled: number;
  reenabled: number;
  /** Existing rows re-keyed to a new objectSid (AD account recreated). */
  rebound: number;
  /** Users whose AD group membership changed this run (rules re-applied). */
  groupsUpdated: number;
  /** AD groups auto-provisioned from memberOf this run. */
  groupsCreated: number;
  skipped: number;
  skippedReasons: Array<{ username: string; reason: string }>;
  totalInDirectory: number;
  durationMs: number;
}

/**
 * Directory import (docs/03). Pulls every account from the DC so the admin
 * console can show the whole domain and pre-assign claims to users who have
 * never logged in — the login path alone only ever learns about users who
 * show up.
 *
 * Invariants:
 *  - Imports create users; they never grant claims. Authorization stays an
 *    explicit admin action.
 *  - Nothing is ever deleted: an AD account that disappears or is disabled
 *    flips `User.adEnabled` to false, which the login path refuses. Grants,
 *    sessions and audit history survive.
 *  - `User.status` (admin intent) and `User.adEnabled` (directory state) are
 *    independent; the sync only touches the latter.
 *  - A username collision with an existing local user skips that account and
 *    reports it — one bad row never aborts the run.
 */
@Injectable()
export class AdSyncService implements OnModuleInit, OnApplicationBootstrap {
  private readonly logger = new Logger(AdSyncService.name);

  /**
   * Mutual exclusion across replicas. The IdP runs as several processes and
   * each one schedules its own timer; a process-local boolean would let all
   * of them import the directory at once. The lock TTL is generous for a
   * large directory and is refreshed while the run is in flight.
   */
  private static readonly LOCK = 'ad-sync';
  private static readonly LOCK_TTL_MS = 10 * 60_000;
  private static readonly LOCK_REFRESH_MS = 60_000;

  private timer?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaProvider,
    private readonly ad: AdIdentitySource,
    private readonly securityEvents: SecurityEventService,
    private readonly adGroups: AdGroupService,
    private readonly configService: ConfigService<Configs>,
    private readonly lock: RedisLockService,
  ) {}

  onModuleInit(): void {
    const ldap = this.configService.getOrThrow<LdapConfigs>('ldap');
    if (ldap.devMode) {
      this.logger.log('directory sync disabled — IDENTITY_DEV_MODE=true (no domain controller)');
      return;
    }

    const { intervalMinutes } = ldap.sync;
    if (intervalMinutes > 0) {
      this.timer = setInterval(
        () => void this.backgroundSync('schedule'),
        intervalMinutes * 60 * 1000,
      );
      this.timer.unref?.(); // never hold the process open for a sync
      this.logger.log(`directory sync scheduled every ${intervalMinutes} minute(s)`);
    }
  }

  onApplicationBootstrap(): void {
    const ldap = this.configService.getOrThrow<LdapConfigs>('ldap');
    if (!ldap.devMode && ldap.sync.onStartup) {
      void this.backgroundSync('startup');
    }
  }

  /** True while any replica is running an import. */
  async isRunning(): Promise<boolean> {
    return this.lock.isHeld(AdSyncService.LOCK);
  }

  /** Manual trigger — 409 while another replica (or this one) is running. */
  async syncNow(): Promise<AdSyncSummary> {
    const outcome = await this.sync('manual');
    if (outcome === 'busy') throw new ConflictException('a directory sync is already running');
    return outcome;
  }

  /** Live preview: what the DC returns right now, without writing anything. */
  async preview(): Promise<AdDirectoryUser[]> {
    return this.ad.listUsers();
  }

  /** Latest runs for the console's sync card. */
  async status() {
    const runs = await this.prisma.adSyncRun.findMany({ orderBy: { startedAt: 'desc' }, take: 10 });
    const adUsers = await this.prisma.user.count({ where: { source: 'ad' } });
    return { running: await this.isRunning(), adUsers, runs };
  }

  /** Periodic/startup runs must never take the process down. */
  private async backgroundSync(trigger: AdSyncTrigger): Promise<void> {
    try {
      const summary = await this.sync(trigger);
      if (summary === 'busy') {
        this.logger.log(`skipping ${trigger} sync — another replica is running one`);
        return;
      }
      this.logger.log(
        `directory sync (${trigger}) — created ${summary.created}, updated ${summary.updated}, ` +
          `disabled ${summary.disabled}, reenabled ${summary.reenabled}, rebound ${summary.rebound}, ` +
          `skipped ${summary.skipped}`,
      );
    } catch (err) {
      this.logger.error(`directory sync (${trigger}) failed: ${String(err)}`);
    }
  }

  private async sync(trigger: AdSyncTrigger): Promise<AdSyncSummary | 'busy'> {
    const token = await this.lock.acquire(AdSyncService.LOCK, AdSyncService.LOCK_TTL_MS);
    if (!token) return 'busy';

    // Keep the lock alive while a large directory is imported; losing it is
    // not fatal (the import is idempotent) but it means another replica may
    // have started, so stop refreshing and let it finish.
    const refresh = setInterval(() => {
      void this.lock.extend(AdSyncService.LOCK, token, AdSyncService.LOCK_TTL_MS);
    }, AdSyncService.LOCK_REFRESH_MS);
    refresh.unref?.();

    const startedAt = new Date();
    const skippedReasons: Array<{ username: string; reason: string }> = [];
    let created = 0;
    let updated = 0;
    let disabled = 0;
    let reenabled = 0;
    let rebound = 0;
    let groupsUpdated = 0;
    let groupsCreated = 0;
    let totalInDirectory = 0;
    let run: { id: string } | undefined;
    // Users whose AD group membership changed this run — rules are re-applied
    // after the directory loop so group-derived namespaces/roles/claims track
    // directory changes without waiting for each user's next login.
    const membershipChanged: Array<{ id: string; username: string; groups: string[] }> = [];

    try {
      run = await this.prisma.adSyncRun.create({ data: { trigger, status: 'running' } });
      const directory = await this.ad.listUsers();
      totalInDirectory = directory.length;

      // Auto-provision every AD group seen in the directory (same idea as
      // importing users): a group row exists after sync without the admin
      // having to add it manually. Existing rows keep their status/assignments.
      const directoryGroups = new Map<string, ReturnType<typeof parseAdGroups>[number]>();
      for (const entry of directory) {
        for (const p of parseAdGroups(entry.groups ?? [])) {
          if (!directoryGroups.has(p.groupKey)) directoryGroups.set(p.groupKey, p);
        }
      }
      groupsCreated = await this.adGroups.ensureGroups([...directoryGroups.values()], 'ad-sync');

      // One query for the whole existing AD side — the map is keyed by the
      // canonical externalId (objectSid), never by username (recycled).
      const existing = await this.prisma.user.findMany({ where: { source: 'ad' } });
      const byExternalId = new Map(existing.map((u) => [u.externalId ?? '', u]));
      const seen = new Set<string>();

      for (const entry of directory) {
        seen.add(entry.externalId);
        const current = byExternalId.get(entry.externalId);

        if (current) {
          const changes: Record<string, unknown> = { adSyncedAt: startedAt };
          let profileChanged = false;
          if (current.username !== entry.username) {
            changes.username = entry.username;
            profileChanged = true;
          }
          if ((current.email ?? undefined) !== entry.email) {
            changes.email = entry.email;
            profileChanged = true;
          }
          if ((current.displayName ?? undefined) !== entry.displayName) {
            changes.displayName = entry.displayName;
            profileChanged = true;
          }

          // Directory state flips only when it actually changed — an admin
          // disable (status) is a different column and stays untouched.
          if (current.adEnabled !== entry.enabled) {
            changes.adEnabled = entry.enabled;
            if (entry.enabled) reenabled++;
            else disabled++;
          }

          // The timestamp is meaningful (the vanished sweep keys on it), so
          // every run touches its own users even when the profile is unchanged.
          await this.prisma.user.update({ where: { id: current.id }, data: changes });
          if (profileChanged) updated++;

          // Record AD group membership and flag users whose membership changed
          // so group rules are re-applied below.
          const parsedGroups = parseAdGroups(entry.groups ?? []);
          const membershipDiff = await this.adGroups.syncUserMembership(current.id, parsedGroups, startedAt);
          if (membershipDiff) {
            membershipChanged.push({ id: current.id, username: entry.username, groups: entry.groups ?? [] });
          }
          continue;
        }

        // No row for this SID. Before creating anything, check the username:
        // it is globally unique, so a local user holding it is an admin
        // decision the sync must not make.
        const collision = await this.prisma.user.findUnique({
          where: { username: entry.username },
          select: { id: true, source: true, externalId: true, adEnabled: true },
        });

        if (collision?.source === 'ad' && collision.externalId && !seen.has(collision.externalId)) {
          // The same username under a DIFFERENT SID, and that old SID is not in
          // the directory at all → the AD account was deleted and recreated
          // (the normal outcome of rebuilding a dev DC: `down -v` provisions a
          // fresh domain with a new domain SID, so every user's SID changes).
          // Re-key the existing row instead of wedging on a collision: the
          // row IS the person's seat in the IdP, and its grants/sessions are
          // what an admin curated. AD usernames are unique per directory, so
          // two live accounts cannot both claim one name.
          await this.prisma.user.update({
            where: { id: collision.id },
            data: {
              externalId: entry.externalId,
              email: entry.email,
              displayName: entry.displayName,
              adEnabled: entry.enabled,
              adSyncedAt: startedAt,
            },
          });
          byExternalId.set(entry.externalId, {
            id: collision.id,
            username: entry.username,
            externalId: entry.externalId,
            email: entry.email,
            displayName: entry.displayName,
            adEnabled: entry.enabled,
            adSyncedAt: startedAt,
          } as never);
          rebound++;
          await this.adGroups.syncUserMembership(collision.id, parseAdGroups(entry.groups ?? []), startedAt);
          await this.adGroups.applyGroupsForUser(collision.id, entry.username, entry.groups ?? []);
          this.logger.warn(
            `rebound '${entry.username}' to a new objectSid (${collision.externalId} → ${entry.externalId}) — ` +
              'the directory account was recreated',
          );
          continue;
        }

        if (collision) {
          skippedReasons.push({
            username: entry.username,
            reason: `username already exists as ${collision.source === 'ad' ? 'an AD' : 'a ' + collision.source} user`,
          });
          continue;
        }

        try {
          const createdUser = await this.prisma.user.create({
            data: {
              source: 'ad',
              externalId: entry.externalId,
              username: entry.username,
              email: entry.email,
              displayName: entry.displayName,
              status: 'active',
              adEnabled: entry.enabled,
              adSyncedAt: startedAt,
            },
          });
          created++;
          const parsedGroups = parseAdGroups(entry.groups ?? []);
          if (parsedGroups.length > 0) {
            await this.adGroups.syncUserMembership(createdUser.id, parsedGroups, startedAt);
            membershipChanged.push({ id: createdUser.id, username: entry.username, groups: entry.groups ?? [] });
          }
        } catch (err) {
          // P2002 = a concurrent run/login created it between the lookup and
          // the write. Report, don't abort.
          if ((err as { code?: string }).code === 'P2002') {
            skippedReasons.push({ username: entry.username, reason: 'created concurrently — skipped' });
          } else {
            skippedReasons.push({ username: entry.username, reason: String(err) });
          }
        }
      }

      // Re-apply group-assigned namespaces/roles/claims for every user whose
      // membership changed this run (group rules otherwise apply at next login).
      for (const u of membershipChanged) {
        try {
          await this.adGroups.applyGroupsForUser(u.id, u.username, u.groups);
          groupsUpdated++;
        } catch (err) {
          this.logger.warn(`group rules apply failed for '${u.username}': ${String(err)}`);
        }
      }

      // Accounts a PREVIOUS sync observed but this run did not: deleted from
      // AD outright (disabled ones were already flipped in the loop above).
      // Flag, never delete (grants/sessions/audit survive). Users with a null
      // adSyncedAt are deliberately excluded — they were created by a JIT
      // login, and a filter/permission gap in the service-account search must
      // not disable somebody who can still authenticate.
      const vanished = await this.prisma.user.updateMany({
        where: {
          source: 'ad',
          adEnabled: true,
          adSyncedAt: { lt: startedAt },
        },
        data: { adEnabled: false },
      });
      disabled += vanished.count;

      const summary: AdSyncSummary = {
        runId: run.id,
        trigger,
        created,
        updated,
        disabled,
        reenabled,
        rebound,
        groupsUpdated,
        groupsCreated,
        skipped: skippedReasons.length,
        skippedReasons,
        totalInDirectory,
        durationMs: Date.now() - startedAt.getTime(),
      };

      await this.prisma.adSyncRun.update({
        where: { id: run.id },
        data: {
          status: 'success',
          finishedAt: new Date(),
          created,
          updated,
          disabled,
          reenabled,
          rebound,
          groupsUpdated,
          groupsCreated,
          skipped: skippedReasons.length,
        },
      });
      await this.securityEvents.record({
        type: 'ad_sync_completed',
        detail: { ...summary, seen: seen.size },
      });
      return summary;
    } catch (err) {
      // A failure before the run row exists (AD unreachable, DB error) has
      // nothing to mark failed — the lock still gets released in `finally`.
      if (run) {
        await this.prisma.adSyncRun
          .update({
            where: { id: run.id },
            data: {
              status: 'failed',
              finishedAt: new Date(),
              created,
              updated,
              disabled,
              reenabled,
              rebound,
              groupsUpdated,
              groupsCreated,
              skipped: skippedReasons.length,
              error: err instanceof Error ? err.message : String(err),
            },
          })
          .catch(() => undefined);
      }
      await this.securityEvents.record({
        type: 'ad_sync_failed',
        detail: { trigger, error: err instanceof Error ? err.message : String(err) },
      });
      throw err;
    } finally {
      clearInterval(refresh);
      await this.lock.release(AdSyncService.LOCK, token);
    }
  }
}
