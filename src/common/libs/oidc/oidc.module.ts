import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OidcConfigs } from '#common/config/configs/oidc.config.js';
import { Configs } from '#common/config/config.type.js';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';
import { ClaimsModule } from '#modules/claims/claims.module.js';
import { ClaimsServiceContract } from '#modules/claims/contracts/claims-service.contract.js';
import { UserModule } from '#modules/user/user.module.js';
import { UsersServiceContract } from '#modules/user/contracts/user-service.contract.js';
import { createOidcProvider } from './oidc-provider.factory.js';
import type { RedisLike } from './adapters/redis.adapter.js';

export const OIDC_PROVIDER = 'OIDC_PROVIDER';

/**
 * Mounts the certified oidc-provider instance as a DI token (docs/07).
 * The express middleware itself is attached in main.ts (before the global
 * 'api' prefix routes); this module only owns construction and DI wiring.
 */
@Module({
  imports: [ClaimsModule, UserModule],
  providers: [
    {
      provide: OIDC_PROVIDER,
      inject: [ConfigService, PrismaProvider, ClaimsServiceContract, UsersServiceContract],
      useFactory: async (
        configService: ConfigService<Configs>,
        prisma: PrismaProvider,
        claimsService: ClaimsServiceContract,
        usersService: UsersServiceContract,
      ) => {
        // REDIS_URL → runtime protocol state lives in Redis (docs/05).
        // Dynamic import: dev/test boots without Redis at all.
        let redis: RedisLike | undefined;
        const redisUrl = process.env.REDIS_URL;
        if (redisUrl) {
          const { default: Redis } = await import('ioredis');
          redis = new Redis(redisUrl, { maxRetriesPerRequest: 2 }) as unknown as RedisLike;
        }
        return createOidcProvider({
          config: configService.getOrThrow<OidcConfigs>('oidc'),
          prisma,
          claimsService,
          usersService,
          redis,
        });
      },
    },
  ],
  exports: [OIDC_PROVIDER],
})
export class OidcModule {}
