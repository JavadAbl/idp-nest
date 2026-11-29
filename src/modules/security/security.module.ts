import { Module, Global } from '@nestjs/common';
import { SecurityEventService } from './services/security-event.service.js';
import { LoginThrottleService } from './services/login-throttle.service.js';
import { GroupClaimService } from './services/group-claim.service.js';
import { BackchannelLogoutService } from './services/backchannel-logout.service.js';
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
  providers: [SecurityEventService, LoginThrottleService, GroupClaimService, BackchannelLogoutService],
  exports: [SecurityEventService, LoginThrottleService, GroupClaimService, BackchannelLogoutService],
})
export class SecurityModule {}
