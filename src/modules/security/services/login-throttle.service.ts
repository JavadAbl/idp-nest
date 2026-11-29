import { Inject, Injectable, HttpException, HttpStatus } from '@nestjs/common';
import { SecurityEventService } from './security-event.service.js';
import { MemoryThrottleStore, ThrottleCounterStore, THROTTLE_STORE, type ThrottleEntry } from './throttle-stores.js';

/**
 * Login rate limiting (docs/08 brute force; docs/09 Phase 4).
 *
 * Two counters, both sliding windows:
 *  - per-username+ip:  MAX_ATTEMPTS failures within WINDOW_MS → locked for
 *    LOCKOUT_MS (even correct passwords are rejected inside the window);
 *  - per-ip: MAX_ATTEMPTS * 4 within WINDOW_MS → same lockout (one host
 *    spraying many usernames).
 *
 * Counter STATE lives behind ThrottleCounterStore: process memory in
 * dev/test, Redis in prod (shared across replicas, survives restarts).
 * The locking semantics here are store-agnostic and contract-tested
 * against both implementations.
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
    if (ipEntry && ipEntry.failures.length >= LoginThrottleService.MAX_ATTEMPTS * 4 && ipEntry.lockedUntil > now) {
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
    const userEntry = await this.bump(this.userKey(username, ip), now);
    if (userEntry.lockedUntil > now) {
      await this.securityEvents.record({
        type: 'login_locked',
        username,
        ip,
        detail: {
          scope: 'username',
          failures: userEntry.failures.length,
          lockoutSeconds: LoginThrottleService.LOCKOUT_MS / 1000,
        },
      });
    }
    if (ip) {
      const ipEntry = await this.bump(this.ipKey(ip), now);
      // The ip locks at 4× the per-username threshold (NAT-friendly).
      if (
        ipEntry.failures.length >= LoginThrottleService.MAX_ATTEMPTS * 4 &&
        ipEntry.failures.length % LoginThrottleService.MAX_ATTEMPTS === 0
      ) {
        ipEntry.lockedUntil = now + LoginThrottleService.LOCKOUT_MS;
        await this.securityEvents.record({
          type: 'login_locked',
          ip,
          detail: { scope: 'ip', failures: ipEntry.failures.length },
        });
      }
      await this.store.set(this.ipKey(ip), ipEntry, LoginThrottleService.WINDOW_MS + LoginThrottleService.LOCKOUT_MS);
    }
    await this.securityEvents.record({ type: 'login_failed', username, ip });
    this.gc();
  }

  async recordSuccess(username: string, ip?: string): Promise<void> {
    await this.store.delete(this.userKey(username, ip));
    if (ip) await this.store.delete(this.ipKey(ip));
    await this.gc();
  }

  /** Direct check for tests: is this username+ip locked right now? */
  async isLocked(username: string, ip?: string): Promise<boolean> {
    const now = Date.now();
    for (const key of [this.userKey(username, ip), this.ipKey(ip)]) {
      if (!key) continue;
      if ((await this.store.get(key))?.lockedUntil ?? 0 > now) return true;
    }
    return false;
  }

  /** Add a failure timestamp to a counter, re-locking when over threshold. */
  private async bump(key: string, now: number): Promise<ThrottleEntry> {
    const entry = (await this.store.get(key)) ?? { failures: [], lockedUntil: 0 };
    entry.failures = [
      ...entry.failures.filter((t) => now - t < LoginThrottleService.WINDOW_MS),
      now,
    ];
    if (entry.failures.length >= LoginThrottleService.MAX_ATTEMPTS && entry.lockedUntil <= now) {
      entry.lockedUntil = now + LoginThrottleService.LOCKOUT_MS;
    }
    await this.store.set(key, entry, LoginThrottleService.WINDOW_MS + LoginThrottleService.LOCKOUT_MS);
    return entry;
  }

  private userKey(username: string, ip?: string): string {
    return `user:${username.toLowerCase()}@${ip ?? 'unknown'}`;
  }

  private ipKey(ip?: string): string | undefined {
    return ip ? `ip:${ip}` : undefined;
  }

  private async gc(): Promise<void> {
    // Redis store: TTLs garbage-collect expired entries — nothing to do.
    if (!(this.store instanceof MemoryThrottleStore)) return;
    const now = Date.now();
    for (const [key, entry] of this.store.entries()) {
      if (
        entry.lockedUntil <= now &&
        entry.failures.every((t) => now - t >= LoginThrottleService.WINDOW_MS)
      ) {
        await this.store.delete(key);
      }
    }
  }
}
