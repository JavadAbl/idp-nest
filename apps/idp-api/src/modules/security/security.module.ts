import { Module, Global } from '@nestjs/common';
import { RedisThrottleStore, THROTTLE_STORE } from './services/throttle-stores.js';
import type { RedisLike } from '#common/infrastructure/redis/redis.contract.js';
import { IAM_REDIS } from '#common/infrastructure/redis/redis.contract.js';
import { SecurityEventService } from './services/security-event.service.js';
import { LoginThrottleService } from './services/login-throttle.service.js';
import { AdGroupService } from './services/ad-group.service.js';
import { BackchannelLogoutService } from './services/backchannel-logout.service.js';
import { AlertDispatcherService } from './services/alert-dispatcher.service.js';
import { SharedDenyListService } from './services/shared-deny-list.service.js';
import { TokenSettingsService } from './services/token-settings.service.js';
import { LogoutSettingsService } from './services/logout-settings.service.js';
import { SecurityController } from './controllers/security.controller.js';
import { AdGroupController } from './controllers/ad-group.controller.js';
import { TokenSettingsController } from './controllers/token-settings.controller.js';
import { LogoutSettingsController } from './controllers/logout-settings.controller.js';
import { BrokerModule } from '#common/infrastructure/broker/broker.module.js';

/**
 * Security module (docs/09 Phase 4): login throttling, the security audit
 * trail, AD groups, back-channel logout delivery, and the runtime
 * token-lifetime settings (admin console → Tokens). Global — the throttle
 * and event services are hot-path dependencies of the interaction and
 * session flows; TokenSettingsService is a hot-path dependency of the
 * oidc-provider's ttl functions (per-issuance reads).
 */
@Global()
@Module({
  imports: [BrokerModule],
  controllers: [SecurityController, AdGroupController, TokenSettingsController, LogoutSettingsController],
  providers: [
    AlertDispatcherService,
    SecurityEventService,
    AdGroupService,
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
  exports: [SecurityEventService, LoginThrottleService, AdGroupService, BackchannelLogoutService, SharedDenyListService, TokenSettingsService, LogoutSettingsService],
})
export class SecurityModule {}
