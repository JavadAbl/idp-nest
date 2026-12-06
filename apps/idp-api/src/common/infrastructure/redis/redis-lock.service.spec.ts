import { describe, expect, it } from 'vitest';
import RedisMock from 'ioredis-mock';
import { RedisLockService } from './redis-lock.service.js';
import type { RedisLike } from './redis.contract.js';

/**
 * ioredis-mock shares one store per host:port/db by default, so each case
 * takes its own db number. Two services on the SAME db is the case that
 * matters: two IdP replicas, one Redis.
 */
let nextDb = 1;
const sharedRedis = (): { a: RedisLike; b: RedisLike } => {
  const db = nextDb++;
  return {
    a: new RedisMock({ db }) as unknown as RedisLike,
    b: new RedisMock({ db }) as unknown as RedisLike,
  };
};

/** Two replicas over one shared store. */
function replicas(): { a: RedisLockService; b: RedisLockService } {
  const { a, b } = sharedRedis();
  return { a: new RedisLockService(a), b: new RedisLockService(b) };
}

describe('RedisLockService', () => {
  it('only one replica can hold the lock', async () => {
    const { a, b } = replicas();

    const token = await a.acquire('ad-sync', 60_000);
    expect(token).toEqual(expect.any(String));
    expect(await b.acquire('ad-sync', 60_000)).toBeNull();
  });

  it('reports whether any replica holds it', async () => {
    const { a, b } = replicas();
    expect(await b.isHeld('ad-sync')).toBe(false);

    await a.acquire('ad-sync', 60_000);
    expect(await b.isHeld('ad-sync')).toBe(true);
  });

  it('a release frees the lock for another replica', async () => {
    const { a, b } = replicas();
    const token = await a.acquire('ad-sync', 60_000);

    await a.release('ad-sync', token!);

    expect(await b.acquire('ad-sync', 60_000)).toEqual(expect.any(String));
  });

  it('a stale holder cannot release or extend someone else’s lock', async () => {
    const { a, b } = replicas();
    // A takes the lock then loses it (as if its TTL expired and B took over).
    const staleToken = await a.acquire('ad-sync', 60_000);
    await a.release('ad-sync', staleToken!);
    await b.acquire('ad-sync', 60_000);

    await a.release('ad-sync', staleToken!); // no-op: A is not the owner
    expect(await b.isHeld('ad-sync')).toBe(true);

    expect(await a.extend('ad-sync', staleToken!, 60_000)).toBe(false);
    expect(await a.isHeld('ad-sync')).toBe(true); // still B's, untouched
  });

  it('extend refreshes the TTL for the owner', async () => {
    const { a } = replicas();
    const token = await a.acquire('ad-sync', 1_000);

    expect(await a.extend('ad-sync', token!, 60_000)).toBe(true);
  });

  it('locks on different keys are independent', async () => {
    const { a, b } = replicas();
    await a.acquire('ad-sync', 60_000);
    expect(await b.acquire('other-job', 60_000)).toEqual(expect.any(String));
  });
});
