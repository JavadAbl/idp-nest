import { Module, type Provider } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { isProd } from '#common/config/configs/app.config.js';
import { BrokerConfigs } from '#common/config/configs/broker.config.js';
import { Configs } from '#common/config/config.type.js';
import { PrismaModule } from '#common/infrastructure/database/prisma.module.js';
import { AmqpBrokerDriver } from './amqp-broker.driver.js';
import { MemoryBrokerDriver } from './memory-broker.driver.js';
import { BrokerDriver, BrokerDriverToken } from './broker.driver.js';
import { BrokerService } from './broker.service.js';

export const BROKER_IDP_KEY = 'BROKER_IDP_KEY';

/**
 * Broker wiring (docs/04, docs/07):
 * - AMQP driver when BROKER_URL is set (prod; hard-fails in prod without it)
 * - Memory driver otherwise (dev/test — full pipeline, single process)
 *
 * Consumers for inbound events are registered by the IAM modules
 * (ClaimsModule registers catalog sync + runtime binding) via a shared
 * bootstrap hook: broker.bindDriver() is called from AppModule's ON_INIT
 * seam in main.ts after all modules had their registerConsumer calls.
 */
@Module({
  imports: [ConfigModule, PrismaModule],
  providers: [
    MemoryBrokerDriver,
    {
      provide: BrokerDriverToken,
      inject: [MemoryBrokerDriver, ConfigService],
      useFactory: (memory: MemoryBrokerDriver, configService: ConfigService<Configs>) => {
        const config = configService.get<BrokerConfigs>('broker');
        if (config?.url) {
          return new AmqpBrokerDriver(config.url) as BrokerDriver;
        }
        if (isProd()) {
          throw new Error('BROKER_URL is required in production (RabbitMQ broker)');
        }
        return memory;
      },
    },
    {
      provide: BROKER_IDP_KEY,
      inject: [ConfigService],
      useFactory: (configService: ConfigService<Configs>) => {
        const config = configService.getOrThrow<BrokerConfigs>('broker');
        if (isProd() && !process.env.BROKER_IDP_KEY) {
          throw new Error('BROKER_IDP_KEY is required in production');
        }
        return config.idpKey;
      },
    },
    BrokerService,
  ],
  exports: [BrokerService, BrokerDriverToken, BROKER_IDP_KEY],
})
export class BrokerModule {
  static forRoot(): Array<Provider> {
    return [BrokerModule];
  }
}
