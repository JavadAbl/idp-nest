import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OidcConfigs } from '#common/config/configs/oidc.config.js';
import { Configs } from '#common/config/config.type.js';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';
import { ClaimsModule } from '#modules/claims/claims.module.js';
import { ClaimsServiceContract } from '#modules/claims/contracts/claims-service.contract.js';
import { UserModule } from '#modules/user/user.module.js';
import { UsersServiceContract } from '#modules/user/contracts/user-service.contract.js';
import { TokenSettingsService } from '#modules/security/services/token-settings.service.js';
import { LogoutSettingsService } from '#modules/security/services/logout-settings.service.js';
import { createOidcProvider } from './oidc-provider.factory.js';
import type { RedisLike } from '#common/infrastructure/redis/redis.contract.js';
import { IAM_REDIS } from '#common/infrastructure/redis/redis.contract.js';

export const OIDC_PROVIDER = 'OIDC_PROVIDER';

/**
 * Mounts the certified oidc-provider instance as a DI token (docs/07).
 * The express middleware itself is attached in main.ts (before the global
 * 'api' prefix routes); this module only owns construction and DI wiring.
 *
 * TokenSettingsService comes from the GLOBAL SecurityModule (no import
 * needed, and importing it would be circular: SecurityModule's controllers
 * sit behind AdminGuard, which is independent of OidcModule — but the
 * session module already depends on OidcModule, so keep the graph flat).
 */
@Module({
  imports: [ClaimsModule, UserModule],
  providers: [
    {
      provide: OIDC_PROVIDER,
      useFactory: (
        configService: ConfigService<Configs>,
        prisma: PrismaProvider,
        claimsService: ClaimsServiceContract,
        usersService: UsersServiceContract,
        redis: RedisLike,
        tokenSettings: TokenSettingsService,
        logoutSettings: LogoutSettingsService,
      ) =>
        createOidcProvider({
          config: configService.getOrThrow<OidcConfigs>('oidc'),
          prisma,
          claimsService,
          usersService,
          // One shared connection; all runtime protocol state lives in Redis.
          redis,
          // Live token lifetimes: ttl entries become functions reading this
          // per issuance, so console edits apply without a provider rebuild.
          tokenSettings,
          // Live logout flow: the logoutSource hook reads this per render.
          logoutSettings,
        }),
      inject: [ConfigService, PrismaProvider, ClaimsServiceContract, UsersServiceContract, IAM_REDIS, TokenSettingsService, LogoutSettingsService],
    },
  ],
  exports: [OIDC_PROVIDER],
})
export class OidcModule {}
