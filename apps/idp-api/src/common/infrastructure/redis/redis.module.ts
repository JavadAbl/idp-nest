import { Global, Inject, Injectable, Logger, Module, type OnApplicationShutdown, type Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RedisConfigs } from '#common/config/configs/redis.config.js';
import { Configs } from '#common/config/config.type.js';
import type { RedisLike } from './redis.contract.js';
import { IAM_REDIS } from './redis.contract.js';
import { RedisLockService } from './redis-lock.service.js';

export { IAM_REDIS };

/**
 * The IdP's SINGLE shared Redis connection (docs/05): one per process, used
 * by everything cross-instance — the oidc-provider runtime adapter, the
 * login-throttle store, the shared session deny-list and the AD-sync lock.
 *
 * Redis is REQUIRED. There is no in-memory fallback: the IdP is expected to
 * run as several replicas behind a load balancer, and per-process state
 * would make a login started on one replica fail on the next request. The
 * factory pings the server at boot, so an unreachable Redis fails startup
 * loudly instead of letting requests error one by one.
 *
 * One connection (not one per feature) keeps reconnect storms and pool
 * accounting in a single place; ioredis pipelines commands itself.
 */

const redisProvider: Provider = {
  provide: IAM_REDIS,
  inject: [ConfigService],
  useFactory: async (configService: ConfigService<Configs>): Promise<RedisLike> => {
    const { url } = configService.getOrThrow<RedisConfigs>('redis');
    const logger = new Logger('RedisModule');

    // ioredis 6: named export (the default export is no longer callable).
    const { Redis } = await import('ioredis');
    const client = new Redis(url, {
      maxRetriesPerRequest: 2,
      // Boot must not hang on a black-holed host; fail and let the
      // orchestrator restart us instead.
      connectTimeout: 5_000,
    });

    // An EventEmitter 'error' with no listener is what prints "[ioredis]
    // Unhandled error event" — and, worse, is thrown by Node. This listener
    // keeps transient reconnect errors visible without crashing the process;
    // commands surface their own failures to callers.
    client.on('error', (err: Error) => logger.warn(`redis connection: ${err.message}`));

    try {
      await client.ping();
    } catch (err) {
      // Close the half-open connection before surfacing the error.
      await client.quit().catch(() => undefined);
      throw new Error(`Redis is unreachable at ${url}: ${(err as Error).message}`);
    }

    logger.log(`connected to Redis (${url.replace(/:[^:@/]*@/, ':***@')})`);
    return client as unknown as RedisLike;
  },
};

/** Closes the shared connection on shutdown (rolling deploys, test teardown). */
@Injectable()
class RedisLifecycle implements OnApplicationShutdown {
  constructor(@Inject(IAM_REDIS) private readonly redis: RedisLike) {}

  async onApplicationShutdown(): Promise<void> {
    await this.redis.quit().catch(() => undefined);
  }
}

@Global()
@Module({
  providers: [redisProvider, RedisLifecycle, RedisLockService],
  exports: [redisProvider, RedisLockService],
})
export class RedisModule {}
