import { describe, expect, it } from 'vitest';
import RedisMock from 'ioredis-mock';
import { SharedDenyListService } from './shared-deny-list.service.js';
import type { RedisLike } from '#common/libs/oidc/adapters/redis.adapter.js';

const SID = 'sess-xyz-9';

describe('SharedDenyListService (IdP side)', () => {
  it('addSid → isSidDenied round-trips through the shared key layout', async () => {
    const redis = new RedisMock() as unknown as RedisLike;
    const svc = new SharedDenyListService(redis);
    expect(await svc.isSidDenied(SID)).toBe(false);
    await svc.addSid(SID);
    expect(await svc.isSidDenied(SID)).toBe(true);
  });

  it('writes carry a TTL — entries self-GC after the token window', async () => {
    const redis = new RedisMock() as unknown as RedisLike;
    const svc = new SharedDenyListService(redis);
    await svc.addSid(SID);
    const ttl = await redis.ttl(`iam:denylist:sid:${SID}`);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(2 * 60 * 60 + 10 * 60);
  });

  it('is a no-op without a Redis connection (dev/test never needs one)', async () => {
    const svc = new SharedDenyListService(null);
    await expect(svc.addSid(SID)).resolves.toBeUndefined();
    await expect(svc.isSidDenied(SID)).resolves.toBe(false);
  });

  it('reads fail OPEN on Redis errors', async () => {
    const broken = {
      get: () => Promise.reject(new Error('down')),
    } as unknown as RedisLike;
    const svc = new SharedDenyListService(broken);
    await expect(svc.isSidDenied(SID)).resolves.toBe(false);
  });
});
