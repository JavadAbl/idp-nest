import { describe, expect, it } from 'vitest';
import RedisMock from 'ioredis-mock';
import { MemoryThrottleStore, RedisThrottleStore } from './throttle-stores.js';
import type { ThrottleCounterStore, ThrottleRecordOptions } from './throttle-stores.js';
import type { RedisLike } from '#common/infrastructure/redis/redis.contract.js';

const WINDOW_MS = 5 * 60_000;
const LOCKOUT_MS = 15 * 60_000;

/**
 * ioredis-mock shares one store per host:port/db, so every store under test
 * gets its own db number — otherwise cases would see each other's counters.
 * Two stores on the SAME db is the cross-replica case.
 */
let nextDb = 1;
const freshRedis = (): RedisLike => new RedisMock({ db: nextDb++ }) as unknown as RedisLike;
const sharedRedis = (): { a: RedisLike; b: RedisLike } => {
  const db = nextDb++;
  return {
    a: new RedisMock({ db }) as unknown as RedisLike,
    b: new RedisMock({ db }) as unknown as RedisLike,
  };
};

function options(now: number, limit = 5): ThrottleRecordOptions {
  return { now, windowMs: WINDOW_MS, lockoutMs: LOCKOUT_MS, limit };
}

/** Same state contract for both stores — prod swaps storage, not semantics. */
const stores: Array<[string, () => ThrottleCounterStore]> = [
  ['memory', () => new MemoryThrottleStore()],
  ['redis', () => new RedisThrottleStore(freshRedis())],
];

describe.each(stores)('throttle counter store (%s)', (name, make) => {
  it(`${name}: starts empty`, async () => {
    expect(await make().get('k')).toBeUndefined();
  });

  it(`${name}: records failures and clears on demand`, async () => {
    const store = make();
    const now = Date.now();
    expect(await store.record('k', options(now))).toMatchObject({ count: 1, lockedUntil: 0 });
    expect((await store.get('k'))?.count).toBe(1);

    await store.clear('k');
    expect(await store.get('k')).toBeUndefined();
  });

  it(`${name}: distinct keys are independent`, async () => {
    const store = make();
    const now = Date.now();
    await store.record('a', options(now));
    await store.record('b', options(now));
    await store.record('b', options(now));
    expect((await store.get('a'))?.count).toBe(1);
    expect((await store.get('b'))?.count).toBe(2);
  });

  it(`${name}: failures outside the window are not counted`, async () => {
    const store = make();
    const now = Date.now();
    await store.record('k', options(now - WINDOW_MS - 1));
    const fresh = await store.record('k', options(now));
    expect(fresh.count).toBe(1);
  });

  it(`${name}: locks once the limit is crossed, and reports it exactly once`, async () => {
    const store = make();
    const now = Date.now();
    const results = [];
    for (let i = 0; i < 5; i++) results.push(await store.record('k', options(now, 5)));

    expect(results.slice(0, 4).every((r) => !r.justLocked)).toBe(true);
    expect(results[4]).toMatchObject({ count: 5, justLocked: true });
    // A sixth failure past the limit must not re-announce the lock.
    expect((await store.record('k', options(now, 5))).justLocked).toBe(false);
    expect((await store.get('k'))?.lockedUntil).toBeGreaterThan(now);
  });
});

describe('redis throttle store: cross-replica counting', () => {
  it('two replicas sharing one store accumulate into the same window', async () => {
    const { a, b } = sharedRedis();
    const replicaA = new RedisThrottleStore(a);
    const replicaB = new RedisThrottleStore(b);
    const now = Date.now();

    // Interleave: A, A, B, A, B — a lost-update implementation would report
    // fewer than 5 and never lock.
    await replicaA.record('user:admin@1.2.3.4', options(now, 5));
    await replicaA.record('user:admin@1.2.3.4', options(now, 5));
    await replicaB.record('user:admin@1.2.3.4', options(now, 5));
    await replicaA.record('user:admin@1.2.3.4', options(now, 5));
    const last = await replicaB.record('user:admin@1.2.3.4', options(now, 5));

    expect(last).toMatchObject({ count: 5, justLocked: true });
  });

  it('only one replica reports justLocked for the same limit crossing', async () => {
    const { a, b } = sharedRedis();
    const replicaA = new RedisThrottleStore(a);
    const replicaB = new RedisThrottleStore(b);
    const now = Date.now();

    // Bring the counter to one below the limit, then race the crossing.
    for (let i = 0; i < 4; i++) {
      await replicaA.record('k', options(now, 5));
    }
    const results = await Promise.all([
      replicaA.record('k', options(now, 5)),
      replicaB.record('k', options(now, 5)),
    ]);

    expect(results.filter((r) => r.justLocked)).toHaveLength(1);
  });

  it('writes carry a TTL — Redis is the garbage collector', async () => {
    const redis = freshRedis();
    const store = new RedisThrottleStore(redis);
    await store.record('k', options(Date.now()));
    expect(await redis.pttl('throttle:z:k')).toBeGreaterThan(0);
  });
});
