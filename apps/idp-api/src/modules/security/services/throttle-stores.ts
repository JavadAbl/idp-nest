import type { RedisLike } from '#common/infrastructure/redis/redis.contract.js';

/** DI token — LoginThrottleService consumes the store behind this. */
export const THROTTLE_STORE = 'THROTTLE_STORE';

/**
 * Login-throttle counters (docs/08 brute force).
 *
 * The store owns the WINDOW arithmetic so it can be done server-side: with
 * several IdPs behind a load balancer, a read → filter → write in the
 * service would let two replicas each persist "one failure" from the same
 * pair of events and lose a count — an attacker then gets a free extra
 * attempt per lost update. `record()` is therefore a single atomic step.
 *
 * State is a sliding window of failure timestamps per key, plus a lock
 * expiry. Redis TTLs are the garbage collector; there is no sweep.
 */
export interface ThrottleEntry {
  /** Failures inside the current counting window. */
  count: number;
  /** Epoch ms until which the key is locked; 0 when not locked. */
  lockedUntil: number;
}

export interface ThrottleRecordOptions {
  now: number;
  windowMs: number;
  lockoutMs: number;
  /** Failures at or above this count lock the key. */
  limit: number;
}

export interface ThrottleRecordResult extends ThrottleEntry {
  /** True only for the failure that crossed `limit` (not for later ones). */
  justLocked: boolean;
}

export interface ThrottleCounterStore {
  /** Current state without recording a failure. */
  get(key: string): Promise<ThrottleEntry | undefined>;
  /** Append one failure inside the window and lock on `limit`. Atomic. */
  record(key: string, options: ThrottleRecordOptions): Promise<ThrottleRecordResult>;
  /** Drop the key entirely (successful login). */
  clear(key: string): Promise<void>;
}

const windowKey = (key: string) => `throttle:z:${key}`;
const lockKey = (key: string) => `throttle:lock:${key}`;

/** Shared by both implementations so lock semantics cannot drift. */
function nextLock(
  count: number,
  lockedUntil: number,
  now: number,
  lockoutMs: number,
  limit: number,
): { lockedUntil: number; justLocked: boolean } {
  if (count >= limit && lockedUntil <= now) return { lockedUntil: now + lockoutMs, justLocked: true };
  return { lockedUntil, justLocked: false };
}

/**
 * Redis store — the production path. Counters are shared across replicas and
 * survive restarts.
 *
 * Layout:
 *   throttle:z:<key>     ZSET  timestamp → unique member (the window)
 *   throttle:lock:<key>  STRING epoch-ms of the lock expiry (TTL = lockout)
 *
 * The ZADD/ZREMRANGEBYSCORE/ZCARD sequence runs in one Lua script so
 * concurrent failures from different replicas can never interleave into a
 * lost count. Lock acquisition is `SET … NX`, so only the first replica to
 * cross the limit reports `justLocked` (and writes the audit event).
 */
export class RedisThrottleStore implements ThrottleCounterStore {
  private static readonly RECORD_SCRIPT = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local cutoff = tonumber(ARGV[2])
local ttl = tonumber(ARGV[3])
redis.call('ZADD', key, now, ARGV[4])
redis.call('ZREMRANGEBYSCORE', key, '-inf', cutoff)
local count = redis.call('ZCARD', key)
redis.call('PEXPIRE', key, ttl)
return count
`;

  constructor(private readonly redis: RedisLike) {}

  async get(key: string): Promise<ThrottleEntry | undefined> {
    const [count, locked] = await Promise.all([
      this.redis.zcard(windowKey(key)),
      this.redis.get(lockKey(key)),
    ]);
    const lockedUntil = locked ? Number(locked) : 0;
    if (count === 0 && lockedUntil === 0) return undefined;
    return { count, lockedUntil };
  }

  async record(key: string, options: ThrottleRecordOptions): Promise<ThrottleRecordResult> {
    const { now, windowMs, lockoutMs, limit } = options;
    // Window + lock both die out one lockout after the window closes: past
    // that point neither the failures nor the lock can reject anyone.
    const ttlMs = windowMs + lockoutMs;
    const member = `${now}:${Math.random().toString(36).slice(2, 10)}`;

    const count = Number(
      await this.redis.eval(
        RedisThrottleStore.RECORD_SCRIPT,
        1,
        windowKey(key),
        now,
        now - windowMs,
        ttlMs,
        member,
      ),
    );

    const current = await this.get(key);
    const { lockedUntil, justLocked } = nextLock(
      count,
      current?.lockedUntil ?? 0,
      now,
      lockoutMs,
      limit,
    );

    if (justLocked) {
      // NX: if another replica locked first, keep ITS expiry (durable and
      // equivalent); the loser reports justLocked=false from the read below.
      const acquired = await this.redis.set(
        lockKey(key),
        String(lockedUntil),
        'PX',
        lockoutMs,
        'NX',
      );
      if (acquired !== 'OK') {
        const existing = await this.redis.get(lockKey(key));
        return { count, lockedUntil: existing ? Number(existing) : lockedUntil, justLocked: false };
      }
    }

    return { count, lockedUntil, justLocked };
  }

  async clear(key: string): Promise<void> {
    await this.redis.del(windowKey(key), lockKey(key));
  }
}

/**
 * In-process store — a TEST DOUBLE ONLY (never selected by a module: the
 * security module always builds the Redis store, since the throttle only
 * means something when it is shared). Kept so the sliding-window contract
 * can be tested without a connection.
 */
export class MemoryThrottleStore implements ThrottleCounterStore {
  private readonly windows = new Map<string, number[]>();
  private readonly locks = new Map<string, number>();

  async get(key: string): Promise<ThrottleEntry | undefined> {
    const failures = this.windows.get(key) ?? [];
    const lockedUntil = this.locks.get(key) ?? 0;
    if (failures.length === 0 && lockedUntil === 0) return undefined;
    return { count: failures.length, lockedUntil };
  }

  async record(key: string, options: ThrottleRecordOptions): Promise<ThrottleRecordResult> {
    const { now, windowMs, lockoutMs, limit } = options;
    const failures = (this.windows.get(key) ?? []).filter((t) => now - t < windowMs);
    failures.push(now);
    this.windows.set(key, failures);

    const { lockedUntil, justLocked } = nextLock(
      failures.length,
      this.locks.get(key) ?? 0,
      now,
      lockoutMs,
      limit,
    );
    if (lockedUntil > 0) this.locks.set(key, lockedUntil);
    return { count: failures.length, lockedUntil, justLocked };
  }

  async clear(key: string): Promise<void> {
    this.windows.delete(key);
    this.locks.delete(key);
  }
}
