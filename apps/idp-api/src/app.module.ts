import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { LoggerModule } from 'nestjs-pino';
import { appConfig, appConfigValidationSchema } from '#common/config/configs/app.config.js';
import { databaseConfig, databaseConfigValidationSchema } from '#common/config/configs/database.config.js';
import { loggerConfig, loggerConfigValidationSchema } from '#common/config/configs/logger.config.js';
import { oidcConfig, oidcConfigValidationSchema } from '#common/config/configs/oidc.config.js';
import { redisConfig, redisConfigValidationSchema } from '#common/config/configs/redis.config.js';
import { ldapConfig, ldapConfigValidationSchema } from '#common/config/configs/ldap.config.js';
import { brokerConfig, brokerConfigValidationSchema } from '#common/config/configs/broker.config.js';
import { getLoggerAsyncConfig } from '#common/libs/pino/pino.config.js';
import { Configs } from '#common/config/config.type.js';
import Joi from 'joi';
import { UserModule } from '#modules/user/user.module.js';
import { ClientModule } from '#modules/client/client.module.js';
import { ScopeModule } from '#modules/scope/scope.module.js';
import { PrismaModule } from '#common/infrastructure/database/prisma.module.js';
import { RedisModule } from '#common/infrastructure/redis/redis.module.js';
import { OidcModule } from '#common/libs/oidc/oidc.module.js';
import { IdentityModule } from '#modules/identity/identity.module.js';
import { SvcModule } from '#modules/svc/svc.module.js';
import { ClaimsModule } from '#modules/claims/claims.module.js';
import { SessionModule } from '#modules/session/session.module.js';
import { SecurityModule } from '#modules/security/security.module.js';
import { HealthController } from '#modules/health/health.controller.js';
import { SkillsController } from '#modules/skills/skills.controller.js';

@Module({
  imports: [
    RedisModule,
    ConfigModule.forRoot({
      isGlobal: true,
      load: [appConfig, databaseConfig, loggerConfig, oidcConfig, redisConfig, ldapConfig, brokerConfig],
      validationSchema: Joi.object({
        ...appConfigValidationSchema,
        ...databaseConfigValidationSchema,
        ...loggerConfigValidationSchema,
        ...oidcConfigValidationSchema,
        ...redisConfigValidationSchema,
        ...ldapConfigValidationSchema,
        ...brokerConfigValidationSchema,
      }),
      validationOptions: {
        libraryOptions: {
          allowUnknown: true, // Allows variables not defined in schema
          abortEarly: true, // Stops validation on the first error
        },
      },
    }),

    LoggerModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (configService: ConfigService<Configs, true>) => getLoggerAsyncConfig(configService),
    }),

    PrismaModule,

    // Order matters: OidcModule's factory injects Claims + Users contracts.
    SecurityModule,
    ClaimsModule,
    UserModule,
    ClientModule,
    ScopeModule,
    IdentityModule,
    SvcModule,
    SessionModule,
    OidcModule,
  ],
  controllers: [HealthController, SkillsController],
  providers: [],
})
export class AppModule {}
