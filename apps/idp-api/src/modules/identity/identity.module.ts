import { Module } from '@nestjs/common';
import { AdIdentitySource } from './providers/ad-identity-source.provider.js';
import { LocalIdentitySource } from './providers/local-identity-source.provider.js';
import { IdentityResolverService } from './services/identity-resolver.service.js';
import { AdSyncService } from './services/ad-sync.service.js';
import { LoginInteractionController } from './controllers/login-interaction.controller.js';
import { DevAdminTokenController } from './controllers/dev-admin-token.controller.js';
import { OidcExchangeController } from './controllers/oidc-exchange.controller.js';
import { AdSyncController } from './controllers/ad-sync.controller.js';
import { UserModule } from '#modules/user/user.module.js';
import { OidcModule } from '#common/libs/oidc/oidc.module.js';

@Module({
  imports: [UserModule, OidcModule],
  controllers: [LoginInteractionController, DevAdminTokenController, OidcExchangeController, AdSyncController],
  providers: [AdIdentitySource, LocalIdentitySource, IdentityResolverService, AdSyncService],
  exports: [IdentityResolverService],
})
export class IdentityModule {}
