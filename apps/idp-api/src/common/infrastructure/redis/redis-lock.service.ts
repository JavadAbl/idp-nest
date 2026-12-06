import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { IAM_REDIS } from './redis.contract.js';
import type { RedisLike } from './redis.contract.js';

/**
 * A minimal distributed mutex on the shared Redis connection.
 *
 * Why: several pieces of IdP work must happen on exactly ONE replica —
 * the periodic directory sync is the current user. A process-local boolean
 * only stops two runs inside the same process; with N replicas it stops
 * nothing, so every replica would import the directory at once.
 *
 * Protocol (the standard single-instance-redis lock):
 *   acquire  SET lock:<key> <token> PX <ttl> NX
 *   extend   PEXPIRE lock:<key> <ttl>  — only if the stored token is ours
 *   release  DEL lock:<key>            — only if the stored token is ours
 *
 * The token makes extend/release compare-and-act: a replica whose lock
 * already expired cannot delete the new holder's lock. TTLs keep the lock
 * self-healing if a holder dies without releasing.
 *
 * This is NOT a fencing-token lock (no serializability guarantee). That is
 * sufficient here: the guarded work (an idempotent upsert-based import) is
 * safe to overlap briefly, we only want to avoid the routine duplicate.
 */
@Injectable()
export class RedisLockService {
  private static readonly EXTEND_SCRIPT = `
if redis.call('get', KEYS[1]) == ARGV[1] then
  return redis.call('pexpire', KEYS[1], ARGV[2])
end
return 0
`;

  private static readonly RELEASE_SCRIPT = `
if redis.call('get', KEYS[1]) == ARGV[1] then
  return redis.call('del', KEYS[1])
end
return 0
`;

  constructor(@Inject(IAM_REDIS) private readonly redis: RedisLike) {}

  private key(key: string): string {
    return `lock:${key}`;
  }

  /** Take the lock; returns the owner token, or null when someone else holds it. */
  async acquire(key: string, ttlMs: number): Promise<string | null> {
    const token = randomUUID();
    const result = await this.redis.set(this.key(key), token, 'PX', ttlMs, 'NX');
    return result === 'OK' ? token : null;
  }

  /** Refresh our hold. False means the lock was lost (expired and/or re-taken). */
  async extend(key: string, token: string, ttlMs: number): Promise<boolean> {
    const result = await this.redis.eval(
      RedisLockService.EXTEND_SCRIPT,
      1,
      this.key(key),
      token,
      String(ttlMs),
    );
    return Number(result) === 1;
  }

  /** Release only if we still own it. Safe to call unconditionally. */
  async release(key: string, token: string): Promise<void> {
    await this.redis
      .eval(RedisLockService.RELEASE_SCRIPT, 1, this.key(key), token)
      .catch(() => undefined);
  }

  /** True while any replica holds the lock (used by status endpoints). */
  async isHeld(key: string): Promise<boolean> {
    return (await this.redis.pttl(this.key(key))) > 0;
  }
}
