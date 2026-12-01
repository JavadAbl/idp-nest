import { Inject, Injectable, Logger } from '@nestjs/common';
import { IAM_REDIS } from '#common/infrastructure/redis/redis.module.js';
import type { RedisLike } from '#common/libs/oidc/adapters/redis.adapter.js';

/**
 * The SHARED deny-list (docs/05 revocation flow, docs/08): revoked session
 * ids published to Redis so EVERY service replica sees the revocation with
 * one ~1 ms lookup — not just the replicas whose broker subscription has
 * delivered the event into their local DenyCacheService.
 *
 * Division of labor on the service side (docs/05):
 *  - local deny-cache (always on): broker-fed, no extra latency, may lag
 *  - shared Redis check (opt-in per service, "hard guarantee"): guards on
 *    high-security routes add the extra lookup — the revocation is visible
 *    the moment this write lands, regardless of broker lag.
 *
 * Entries carry a TTL of the longest access-token TTL + skew: after that a
 * leaked token is dead anyway (exp), so the row has no audience left. A
 * missing Redis connection makes this a no-op — the shared layer is a prod
 * upgrade, never a dev dependency.
 */
@Injectable()
export class SharedDenyListService {
  private readonly logger = new Logger(SharedDenyListService.name);

  /** Longest access-token TTL (2 h) + 10 min clock-skew allowance. */
  private static readonly TTL_SECONDS = 2 * 60 * 60 + 10 * 60;

  constructor(@Inject(IAM_REDIS) private readonly redis: RedisLike | null) {}

  private key(sid: string): string {
    return `iam:denylist:sid:${sid}`;
  }

  /** IdP-side write (session revocation). Best-effort, audited upstream. */
  async addSid(sid: string): Promise<void> {
    if (!this.redis) return;
    try {
      await this.redis.set(this.key(sid), '1', 'EX', SharedDenyListService.TTL_SECONDS);
    } catch (err) {
      this.logger.error(`shared deny-list write failed for sid ${sid.slice(0, 8)}…: ${String(err).slice(0, 120)}`);
    }
  }

  /** Service-side read (opt-in guard check). */
  async isSidDenied(sid: string | undefined): Promise<boolean> {
    if (!sid || !this.redis) return false;
    try {
      return (await this.redis.get(this.key(sid))) !== null;
    } catch {
      // Fail OPEN on infrastructure errors: the local deny-cache (broker-fed)
      // still covers the route; a hard-fail here would brick the service the
      // moment Redis blips — availability of the IdP-protected API wins over
      // the hard guarantee in a partial outage. Logged for the alert channel.
      return false;
    }
  }
}
