/**
 * DI token for the shared connection. Declared HERE (not in redis.module.ts)
 * so consumers can inject it without importing the module that provides it:
 * redis.module imports the lock service, the lock service needs the token,
 * and a token import from the module would close that cycle — leaving the
 * value undefined at decorator-evaluation time.
 */
export const IAM_REDIS = 'IAM_REDIS';

/**
 * The minimal Redis command surface the IdP uses — one shared interface for
 * the oidc-provider adapter, the throttle counters and the distributed lock.
 *
 * Kept narrow on purpose: everything here is implemented by ioredis and by
 * ioredis-mock (which the test suites inject), so the contract tests prove
 * the storage swap rather than a particular server.
 *
 * There is exactly ONE connection per process (see redis.module.ts); this
 * file only describes what that connection may be asked to do.
 */
export interface RedisLike {
  get(key: string): Promise<string | null>;

  /** Plain set (no TTL) — used by the adapter when a model carries none. */
  set(key: string, value: string): Promise<'OK' | null>;
  /** Set with a TTL; `nx` makes it conditional (SET … NX). */
  set(
    key: string,
    value: string,
    mode: 'EX' | 'PX',
    ttl: number,
    nx?: 'NX',
  ): Promise<'OK' | null>;

  /** Remaining TTL: -2 key missing, -1 no expiry, else seconds. */
  ttl(key: string): Promise<number>;
  /** Remaining TTL in ms (same sentinel values as ttl). */
  pttl(key: string): Promise<number>;
  /** Refresh an existing TTL. Returns 1 when applied, 0 when the key is gone. */
  pexpire(key: string, ms: number): Promise<number>;

  del(...keys: string[]): Promise<number>;

  sadd(key: string, ...members: string[]): Promise<number>;
  srem(key: string, ...members: string[]): Promise<number>;
  smembers(key: string): Promise<string[]>;

  /** Sorted-set counter primitive (throttle sliding windows). */
  zadd(key: string, score: number, member: string): Promise<number>;
  zremrangebyscore(key: string, min: number | string, max: number | string): Promise<number>;
  zcard(key: string): Promise<number>;

  /** Server-side scripting — needed where read-modify-write would race. */
  eval(script: string, numKeys: number, ...args: Array<string | number>): Promise<unknown>;

  /** Boot-time reachability check (redis.module.ts fails fast without it). */
  ping(): Promise<string>;
  quit(): Promise<unknown>;
}
