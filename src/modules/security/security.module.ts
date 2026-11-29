import { Module, Global } from '@nestjs/common';
import { MemoryThrottleStore, RedisThrottleStore, THROTTLE_STORE } from './services/throttle-stores.js';
import type { RedisLike } from '#common/libs/oidc/adapters/redis.adapter.js';
import { SecurityEventService } from './services/security-event.service.js';
import { LoginThrottleService } from './services/login-throttle.service.js';
import { GroupClaimService } from './services/group-claim.service.js';
import { BackchannelLogoutService } from './services/backchannel-logout.service.js';
import { AlertDispatcherService } from './services/alert-dispatcher.service.js';
import { SecurityController } from './controllers/security.controller.js';

/**
 * Security module (docs/09 Phase 4): login throttling, the security audit
 * trail, AD group→claim mapping rules, back-channel logout delivery.
 * Global — the throttle and event services are hot-path dependencies of
 * the interaction and session flows.
 */
@Global()
@Module({
  controllers: [SecurityController],
  providers: [
    AlertDispatcherService,
    SecurityEventService,
    GroupClaimService,
    BackchannelLogoutService,
    {
      // REDIS_URL → shared, restart-surviving counters across replicas;
      // process memory otherwise (dev/test, docs/08).
      provide: THROTTLE_STORE,
      useFactory: async (): Promise<MemoryThrottleStore | RedisThrottleStore> => {
        if (!process.env.REDIS_URL) return new MemoryThrottleStore();
        const { default: Redis } = await import('ioredis');
        const redis = new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: 2 }) as unknown as RedisLike;
        return new RedisThrottleStore(redis);
      },
    },
    LoginThrottleService,
  ],
  exports: [SecurityEventService, LoginThrottleService, GroupClaimService, BackchannelLogoutService],
})
export class SecurityModule {}
