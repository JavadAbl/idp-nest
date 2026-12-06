import { describe, expect, it } from 'vitest';
import RedisMock from 'ioredis-mock';
import { SharedDenyListService } from './shared-deny-list.service.js';
import type { RedisLike } from '#common/infrastructure/redis/redis.contract.js';

const SID = 'sess-xyz-9';

/** ioredis-mock shares one store per host:port/db — isolate each case. */
let nextDb = 1;
const freshRedis = (): RedisLike => new RedisMock({ db: nextDb++ }) as unknown as RedisLike;
const sharedRedis = (): { a: RedisLike; b: RedisLike } => {
  const db = nextDb++;
  return {
    a: new RedisMock({ db }) as unknown as RedisLike,
    b: new RedisMock({ db }) as unknown as RedisLike,
  };
};

describe('SharedDenyListService (IdP side)', () => {
  it('addSid → isSidDenied round-trips through the shared key layout', async () => {
    const redis = freshRedis();
    const svc = new SharedDenyListService(redis);
    expect(await svc.isSidDenied(SID)).toBe(false);
    await svc.addSid(SID);
    expect(await svc.isSidDenied(SID)).toBe(true);
  });

  it('writes carry a TTL — entries self-GC after the token window', async () => {
    const redis = freshRedis();
    const svc = new SharedDenyListService(redis);
    await svc.addSid(SID);
    const ttl = await redis.ttl(`iam:denylist:sid:${SID}`);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(2 * 60 * 60 + 10 * 60);
  });

  it('a revocation written by one replica is visible to another', async () => {
    const { a, b } = sharedRedis();
    const idpReplica = new SharedDenyListService(a);
    const otherReplica = new SharedDenyListService(b);

    await idpReplica.addSid(SID);

    expect(await otherReplica.isSidDenied(SID)).toBe(true);
  });

  it('reads fail OPEN on Redis errors', async () => {
    const broken = {
      get: () => Promise.reject(new Error('down')),
    } as unknown as RedisLike;
    const svc = new SharedDenyListService(broken);
    await expect(svc.isSidDenied(SID)).resolves.toBe(false);
  });

  it('a missing sid is never denied', async () => {
    const svc = new SharedDenyListService(freshRedis());
    await expect(svc.isSidDenied(undefined)).resolves.toBe(false);
    await expect(svc.isSidDenied('')).resolves.toBe(false);
  });
});
