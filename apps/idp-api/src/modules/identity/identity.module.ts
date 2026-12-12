import { Module } from '@nestjs/common';
import { AdIdentitySource } from './providers/ad-identity-source.provider.js';
import { LocalIdentitySource } from './providers/local-identity-source.provider.js';
import { IdentityResolverService } from './services/identity-resolver.service.js';
import { AdSyncService } from './services/ad-sync.service.js';
import { OidcUserinfoService } from './services/oidc-userinfo.service.js';
import { LoginInteractionController } from './controllers/login-interaction.controller.js';
import { BrandingController } from './controllers/branding.controller.js';
import { AdminTokenController } from './controllers/admin-token.controller.js';
import { ServiceApiController } from './controllers/service-api.controller.js';

import { AdSyncController } from './controllers/ad-sync.controller.js';
import { UserModule } from '#modules/user/user.module.js';
import { ClaimsModule } from '#modules/claims/claims.module.js';
import { OidcModule } from '#common/libs/oidc/oidc.module.js';

@Module({
  imports: [UserModule, ClaimsModule, OidcModule],
  controllers: [
    LoginInteractionController,
    BrandingController,
    AdminTokenController,
    AdSyncController,
    ServiceApiController,
  ],
  providers: [AdIdentitySource, LocalIdentitySource, IdentityResolverService, AdSyncService, OidcUserinfoService],
  // Exported so main.ts / the e2e bootstrap can mount it at /oidc/me, ahead
  // of the provider's own (aud-strict) userinfo route.
  exports: [IdentityResolverService, OidcUserinfoService],
})
export class IdentityModule {}
