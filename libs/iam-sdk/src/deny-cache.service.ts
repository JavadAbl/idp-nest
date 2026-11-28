import { Injectable, Logger } from '@nestjs/common';
import type { SessionRevokedPayload, UserClaimsUpdatedPayload } from './envelope.js';

/**
 * The service-side revocation cache (docs/05): a small in-memory set of
 * revoked `sid`s, primed by `iam.session.revoked` broker events. Access
 * tokens remain mathematically valid until exp — this cache is what closes
 * that window to the event-propagation delay (seconds).
 *
 * Also tracks claim-update ticks per user (`iam.user.claims.updated`) so
 * profile caches can compare-and-flush.
 */
@Injectable()
export class DenyCacheService {
  private readonly logger = new Logger(DenyCacheService.name);
  private readonly revokedSids = new Map<string, number>(); // sid → revokedAt epoch ms

  /** sub → last iam.user.claims.updated emission time. */
  private readonly claimsUpdatedAt = new Map<string, number>();

  /** Hard cap: bounded memory even under attack (LRU-ish trim by age). */
  private static MAX_ENTRIES = 100_000;

  isRevoked(sid: string | undefined): boolean {
    if (!sid) return false;
    return this.revokedSids.has(sid);
  }

  claimsVersion(sub: string): number {
    return this.claimsUpdatedAt.get(sub) ?? 0;
  }

  /** Handlers for the two IdP-emitted broker events. */
  onSessionRevoked(payload: SessionRevokedPayload): void {
    if (this.revokedSids.size >= DenyCacheService.MAX_ENTRIES) this.trim();
    this.revokedSids.set(payload.sid, Date.now());
    this.logger.log(`session ${payload.sid} (user ${payload.sub}) revoked — deny-cache primed`);
  }

  onClaimsUpdated(payload: UserClaimsUpdatedPayload): void {
    this.claimsUpdatedAt.set(payload.sub, Date.now());
    this.logger.log(`claims for user ${payload.sub} changed — flush cached profiles`);
  }

  /** Drop entries older than the longest access-token TTL (2h default). */
  private trim(): void {
    const cutoff = Date.now() - 2 * 60 * 60 * 1000;
    for (const [sid, at] of this.revokedSids) {
      if (at < cutoff) this.revokedSids.delete(sid);
    }
    // Still full (all recent)? Evict oldest to keep memory bounded.
    if (this.revokedSids.size >= DenyCacheService.MAX_ENTRIES) {
      const oldest = [...this.revokedSids.entries()].sort((a, b) => a[1] - b[1])[0];
      if (oldest) this.revokedSids.delete(oldest[0]);
    }
  }
}
