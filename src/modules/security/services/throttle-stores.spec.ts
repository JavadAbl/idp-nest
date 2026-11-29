import { describe, expect, it } from 'vitest';
import RedisMock from 'ioredis-mock';
import { MemoryThrottleStore, RedisThrottleStore } from './throttle-stores.js';
import type { ThrottleCounterStore } from './throttle-stores.js';
import type { RedisLike } from '#common/libs/oidc/adapters/redis.adapter.js';

/** Same state contract for both stores — prod swaps storage, not semantics. */
const stores: Array<[string, () => ThrottleCounterStore]> = [
  ['memory', () => new MemoryThrottleStore()],
  ['redis', () => new RedisThrottleStore(new RedisMock() as unknown as RedisLike)],
];

describe.each(stores)('throttle counter store (%s)', (name, make) => {
  it(`${name}: get/set/delete round-trips the entry`, async () => {
    const store = make();
    expect(await store.get('k')).toBeUndefined();
    await store.set('k', { failures: [1, 2], lockedUntil: 99 }, 60_000);
    expect(await store.get('k')).toEqual({ failures: [1, 2], lockedUntil: 99 });
    await store.delete('k');
    expect(await store.get('k')).toBeUndefined();
  });

  it(`${name}: distinct keys are independent`, async () => {
    const store = make();
    await store.set('a', { failures: [1], lockedUntil: 0 }, 60_000);
    await store.set('b', { failures: [2, 3], lockedUntil: 5 }, 60_000);
    expect((await store.get('a'))?.failures).toEqual([1]);
    expect((await store.get('b'))?.lockedUntil).toBe(5);
  });
});
