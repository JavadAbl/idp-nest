import { Inject, Injectable, HttpException, HttpStatus } from '@nestjs/common';
import { SecurityEventService } from './security-event.service.js';
import { type ThrottleCounterStore, THROTTLE_STORE } from './throttle-stores.js';

/**
 * Login rate limiting (docs/08 brute force; docs/09 Phase 4).
 *
 * Two counters, both sliding windows:
 *  - per-username+ip:  MAX_ATTEMPTS failures within WINDOW_MS → locked for
 *    LOCKOUT_MS (even correct passwords are rejected inside the window);
 *  - per-ip: MAX_ATTEMPTS * 4 within WINDOW_MS → same lockout (one host
 *    spraying many usernames).
 *
 * Counter STATE lives in Redis (shared across replicas, survives restarts).
 * The store performs the window arithmetic in one atomic step, so failures
 * handled by different replicas still add up — see throttle-stores.ts.
 */
@Injectable()
export class LoginThrottleService {
  static readonly MAX_ATTEMPTS = 5;
  static readonly WINDOW_MS = 5 * 60_000; // counting window
  static readonly LOCKOUT_MS = 15 * 60_000; // how long a lockout holds

  constructor(
    private readonly securityEvents: SecurityEventService,
    @Inject(THROTTLE_STORE) private readonly store: ThrottleCounterStore,
  ) {}

  /**
   * Throws 423 (Locked) when the username or source ip is locked out.
   * Called BEFORE credential verification — a locked account never reaches
   * the AD bind (docs/08: don't feed lockout counters to the domain).
   *
   * The per-ip threshold is 4× the per-username one: a shared office NAT
   * must not lock out the whole building because one account is sprayed.
   */
  async assertAllowed(username: string, ip?: string): Promise<void> {
    const now = Date.now();
    const ipEntry = ip ? await this.store.get(this.ipKey(ip)) : undefined;
    if (ipEntry && ipEntry.lockedUntil > now) {
      const seconds = Math.ceil((ipEntry.lockedUntil - now) / 1000);
      throw new HttpException(
        `Too many failed sign-in attempts from your network. Try again in ${seconds}s.`,
        HttpStatus.LOCKED,
      );
    }
    const entry = await this.store.get(this.userKey(username, ip));
    if (entry && entry.lockedUntil > now) {
      const seconds = Math.ceil((entry.lockedUntil - now) / 1000);
      throw new HttpException(
        `Too many failed sign-in attempts. Try again in ${seconds}s.`,
        HttpStatus.LOCKED,
      );
    }
  }

  async recordFailure(username: string, ip?: string): Promise<void> {
    const now = Date.now();

    const userEntry = await this.store.record(this.userKey(username, ip), {
      now,
      windowMs: LoginThrottleService.WINDOW_MS,
      lockoutMs: LoginThrottleService.LOCKOUT_MS,
      limit: LoginThrottleService.MAX_ATTEMPTS,
    });

    // Only the failure that crossed the limit writes the audit event — every
    // replica observes justLocked, but exactly one gets it as true.
    if (userEntry.justLocked) {
      await this.securityEvents.record({
        type: 'login_locked',
        username,
        ip,
        detail: {
          scope: 'username',
          failures: userEntry.count,
          lockoutSeconds: LoginThrottleService.LOCKOUT_MS / 1000,
        },
      });
    }

    if (ip) {
      // The ip locks at 4× the per-username threshold (NAT-friendly).
      const ipEntry = await this.store.record(this.ipKey(ip), {
        now,
        windowMs: LoginThrottleService.WINDOW_MS,
        lockoutMs: LoginThrottleService.LOCKOUT_MS,
        limit: LoginThrottleService.MAX_ATTEMPTS * 4,
      });
      if (ipEntry.justLocked) {
        await this.securityEvents.record({
          type: 'login_locked',
          ip,
          detail: { scope: 'ip', failures: ipEntry.count },
        });
      }
    }

    await this.securityEvents.record({ type: 'login_failed', username, ip });
  }

  async recordSuccess(username: string, ip?: string): Promise<void> {
    await this.store.clear(this.userKey(username, ip));
    if (ip) await this.store.clear(this.ipKey(ip));
  }

  /** Direct check for tests: is this username+ip locked right now? */
  async isLocked(username: string, ip?: string): Promise<boolean> {
    const now = Date.now();
    const keys = [this.userKey(username, ip), ...(ip ? [this.ipKey(ip)] : [])];
    for (const key of keys) {
      if ((await this.store.get(key))?.lockedUntil ?? 0 > now) return true;
    }
    return false;
  }

  private userKey(username: string, ip?: string): string {
    return `user:${username.toLowerCase()}@${ip ?? 'unknown'}`;
  }

  private ipKey(ip: string): string {
    return `ip:${ip}`;
  }
}
