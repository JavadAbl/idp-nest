import { Injectable, HttpException, HttpStatus } from '@nestjs/common';
import { SecurityEventService } from './security-event.service.js';

/**
 * Login rate limiting (docs/08 brute force; docs/09 Phase 4).
 *
 * Two counters, both sliding windows:
 *  - per-username+ip:  MAX_ATTEMPTS failures within WINDOW_MS → locked for
 *    LOCKOUT_MS (even correct passwords are rejected inside the window);
 *  - per-ip: MAX_ATTEMPTS * 4 within WINDOW_MS → same lockout (one host
 *    spraying many usernames).
 *
 * Counters are in-memory — dev/test grade. Production swaps in the Redis
 * store (REDIS_URL plumbing exists); the interface here is the contract.
 */
@Injectable()
export class LoginThrottleService {
  static readonly MAX_ATTEMPTS = 5;
  static readonly WINDOW_MS = 5 * 60_000; // counting window
  static readonly LOCKOUT_MS = 15 * 60_000; // how long a lockout holds

  /** key → { failures: number[], lockedUntil: number } */
  private readonly counters = new Map<string, { failures: number[]; lockedUntil: number }>();

  constructor(private readonly securityEvents: SecurityEventService) {}

  /**
   * Throws 423 (Locked) when the username or source ip is locked out.
   * Called BEFORE credential verification — a locked account never reaches
   * the AD bind (docs/08: don't feed lockout counters to the domain).
   *
   * The per-ip threshold is 4× the per-username one: a shared office NAT
   * must not lock out the whole building because one account is sprayed.
   */
  assertAllowed(username: string, ip?: string): void {
    const now = Date.now();
    const ipEntry = ip && this.counters.get(this.ipKey(ip));
    if (ipEntry && ipEntry.failures.length >= LoginThrottleService.MAX_ATTEMPTS * 4 && ipEntry.lockedUntil > now) {
      const seconds = Math.ceil((ipEntry.lockedUntil - now) / 1000);
      throw new HttpException(
        `Too many failed sign-in attempts from your network. Try again in ${seconds}s.`,
        HttpStatus.LOCKED,
      );
    }
    const entry = this.counters.get(this.userKey(username, ip));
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
    const userEntry = this.bump(this.userKey(username, ip), now);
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
      const ipEntry = this.bump(this.ipKey(ip), now);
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
      this.counters.set(this.ipKey(ip), ipEntry);
    }
    await this.securityEvents.record({ type: 'login_failed', username, ip });
    this.gc();
  }

  recordSuccess(username: string, ip?: string): void {
    this.counters.delete(this.userKey(username, ip));
    this.counters.delete(this.ipKey(ip));
    this.gc();
  }

  /** Direct check for tests: is this username+ip locked right now? */
  isLocked(username: string, ip?: string): boolean {
    const now = Date.now();
    return [this.userKey(username, ip), this.ipKey(ip)].some(
      (key) => (key && (this.counters.get(key)?.lockedUntil ?? 0) > now),
    );
  }

  /** Add a failure timestamp to a counter, re-locking when over threshold. */
  private bump(key: string, now: number): { failures: number[]; lockedUntil: number } {
    const entry = this.counters.get(key) ?? { failures: [], lockedUntil: 0 };
    entry.failures = [
      ...entry.failures.filter((t) => now - t < LoginThrottleService.WINDOW_MS),
      now,
    ];
    if (entry.failures.length >= LoginThrottleService.MAX_ATTEMPTS && entry.lockedUntil <= now) {
      entry.lockedUntil = now + LoginThrottleService.LOCKOUT_MS;
    }
    this.counters.set(key, entry);
    return entry;
  }

  private userKey(username: string, ip?: string): string {
    return `user:${username.toLowerCase()}@${ip ?? 'unknown'}`;
  }

  private ipKey(ip?: string): string | undefined {
    return ip ? `ip:${ip}` : undefined;
  }

  private gc(): void {
    const now = Date.now();
    for (const [key, entry] of this.counters) {
      if (
        entry.lockedUntil <= now &&
        entry.failures.every((t) => now - t >= LoginThrottleService.WINDOW_MS)
      ) {
        this.counters.delete(key);
      }
    }
  }
}
