import { Module, Global } from '@nestjs/common';
import { RedisThrottleStore, THROTTLE_STORE } from './services/throttle-stores.js';
import type { RedisLike } from '#common/infrastructure/redis/redis.contract.js';
import { IAM_REDIS } from '#common/infrastructure/redis/redis.contract.js';
import { SecurityEventService } from './services/security-event.service.js';
import { LoginThrottleService } from './services/login-throttle.service.js';
import { GroupClaimService } from './services/group-claim.service.js';
import { BackchannelLogoutService } from './services/backchannel-logout.service.js';
import { AlertDispatcherService } from './services/alert-dispatcher.service.js';
import { SharedDenyListService } from './services/shared-deny-list.service.js';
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
    SharedDenyListService,
    {
      // Counters must be shared across replicas to mean anything, so the
      // store is always the Redis one. Connection: the global RedisModule
      // (IAM_REDIS) — one process, one connection.
      provide: THROTTLE_STORE,
      inject: [IAM_REDIS],
      useFactory: (redis: RedisLike): RedisThrottleStore => new RedisThrottleStore(redis),
    },
    LoginThrottleService,
  ],
  exports: [SecurityEventService, LoginThrottleService, GroupClaimService, BackchannelLogoutService, SharedDenyListService],
})
export class SecurityModule {}
