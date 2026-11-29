import { RedisLike } from '#common/libs/oidc/adapters/redis.adapter.js';

/** DI token — LoginThrottleService consumes the store behind this. */
export const THROTTLE_STORE = 'THROTTLE_STORE';

/**
 * Storage contract behind LoginThrottleService (docs/08 brute force):
 * the sliding-window counting logic lives in the service; the store only
 * persists per-key state { failures: epoch-ms[], lockedUntil: epoch-ms }.
 *
 * MemoryThrottleStore — dev/test default (per-process).
 * RedisThrottleStore — prod (REDIS_URL): counters survive restarts and are
 * shared across replicas; TTL = lockout window so Redis is the GC.
 */
export interface ThrottleEntry {
  failures: number[];
  lockedUntil: number;
}

export interface ThrottleCounterStore {
  get(key: string): Promise<ThrottleEntry | undefined>;
  set(key: string, entry: ThrottleEntry, ttlMs: number): Promise<void>;
  delete(key: string): Promise<void>;
}

export class MemoryThrottleStore implements ThrottleCounterStore {
  private readonly map = new Map<string, ThrottleEntry>();

  /** For the service's memory-GC pass (tests iterate too). */
  entries(): Iterable<[string, ThrottleEntry]> {
    return this.map.entries();
  }

  async get(key: string): Promise<ThrottleEntry | undefined> {
    return this.map.get(key);
  }

  async set(key: string, entry: ThrottleEntry, ttlMs: number): Promise<void> {
    void ttlMs;
    this.map.set(key, entry);
  }

  async delete(key: string): Promise<void> {
    this.map.delete(key);
  }
}

export class RedisThrottleStore implements ThrottleCounterStore {
  constructor(private readonly redis: RedisLike) {}

  async get(key: string): Promise<ThrottleEntry | undefined> {
    const raw = await this.redis.get(`throttle:${key}`);
    return raw ? (JSON.parse(raw) as ThrottleEntry) : undefined;
  }

  async set(key: string, entry: ThrottleEntry, ttlMs: number): Promise<void> {
    const seconds = Math.max(Math.ceil(ttlMs / 1000), 1);
    await this.redis.set(`throttle:${key}`, JSON.stringify(entry), 'EX', seconds);
  }

  async delete(key: string): Promise<void> {
    await this.redis.del(`throttle:${key}`);
  }
}
