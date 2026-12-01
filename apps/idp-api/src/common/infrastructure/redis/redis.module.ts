import { Global, Module, type Provider } from '@nestjs/common';
import type { RedisLike } from '#common/libs/oidc/adapters/redis.adapter.js';

/**
 * The IdP's SINGLE shared Redis connection (docs/05): one per process, used
 * by everything cross-instance — the oidc-provider runtime adapter, the
 * login-throttle store, and the shared session deny-list. Created only when
 * REDIS_URL is set; absent otherwise (dev/test run fully in-process).
 *
 * One connection (not one per feature) keeps reconnect storms and pool
 * accounting to a single place; ioredis pipelines commands itself.
 */
export const IAM_REDIS = 'IAM_REDIS';

const redisProvider: Provider = {
  provide: IAM_REDIS,
  useFactory: async (): Promise<RedisLike | null> => {
    if (!process.env.REDIS_URL) return null;
    // ioredis 6: named export (the default export is no longer callable).
    const { Redis } = await import('ioredis');
    return new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: 2 }) as unknown as RedisLike;
  },
};

@Global()
@Module({
  providers: [redisProvider],
  exports: [redisProvider],
})
export class RedisModule {}
