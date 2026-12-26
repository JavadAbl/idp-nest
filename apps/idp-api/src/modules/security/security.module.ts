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
import { TokenSettingsService } from './services/token-settings.service.js';
import { LogoutSettingsService } from './services/logout-settings.service.js';
import { SecurityController } from './controllers/security.controller.js';
import { TokenSettingsController } from './controllers/token-settings.controller.js';
import { LogoutSettingsController } from './controllers/logout-settings.controller.js';

/**
 * Security module (docs/09 Phase 4): login throttling, the security audit
 * trail, AD group→claim mapping rules, back-channel logout delivery, and
 * the runtime token-lifetime settings (admin console → Tokens). Global —
 * the throttle and event services are hot-path dependencies of the
 * interaction and session flows; TokenSettingsService is a hot-path
 * dependency of the oidc-provider's ttl functions (per-issuance reads).
 */
@Global()
@Module({
  controllers: [SecurityController, TokenSettingsController, LogoutSettingsController],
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
    TokenSettingsService,
    LogoutSettingsService,
  ],
  exports: [SecurityEventService, LoginThrottleService, GroupClaimService, BackchannelLogoutService, SharedDenyListService, TokenSettingsService, LogoutSettingsService],
})
export class SecurityModule {}
