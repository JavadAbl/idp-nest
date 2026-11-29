import { DynamicModule, Module, Provider } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { DenyCacheService } from './deny-cache.service.js';
import { IamGuard, IAM_GUARD_OPTIONS } from './iam.guard.js';
import type { IamGuardOptions } from './iam.guard.js';
import { IamOidcClientService } from './oidc-client.service.js';
import type { IamOidcClientOptions } from './oidc-client.service.js';
import { IamBrokerService } from './broker/broker.service.js';
import { AmqpBrokerDriver } from './broker/amqp.driver.js';
import { MemoryBrokerDriver } from './broker/memory.driver.js';
import type { BrokerDriver } from './broker/driver.js';
import { BrokerDriverToken } from './broker/driver.js';
import { CatalogScannerService } from './broker/catalog-scanner.service.js';
import { IamBackchannelController } from './iam-backchannel.controller.js';
import { SHARED_DENY_LIST, SharedDenyListClient } from './shared-deny-list.client.js';

/**
 * Everything a client service needs, from config only (docs/09 Phase 3
 * exit criteria): "a new service reaches login + enforced claims with
 * config only — no bespoke auth code."
 *
 *   IamSdkModule.forRoot({
 *     service: 'inventory',
 *     issuer: 'https://sso.corp.local',
 *     resource: 'https://sso.corp.local/rs/inventory',
 *     clientId: 'inventory', clientSecret: '…',
 *     redirectUri: 'https://inventory.corp.local/oidc/callback',
 *     brokerKey: '…',           // issued by the IdP (OidcClient.brokerKey)
 *     idpBrokerKey: '…',        // the IdP's public broker key
 *     brokerUrl: 'amqp://…',    // omit in dev → memory driver
 *   })
 *
 * Then decorate routes with @RequireClaim('inventory.products.delete') and
 * put @UseGuards(IamGuard) on controllers (or as APP_GUARD).
 *
 * After app.listen(), call iamSdk.catalogScanStart(app.getHttpServer()) —
 * the scanner walks the Express router, derives the catalog from the
 * decorators, and publishes it to the IdP (heartbeat re-syncs hourly).
 */
export interface IamSdkOptions extends IamOidcClientOptions {
  /** Broker settings: service namespace, our broker key, the IdP's key. */
  service: string;
  serviceKey: string;
  idpBrokerKey: string;
  /** RabbitMQ URL; omit for the in-memory dev driver. */
  brokerUrl?: string;
  /** Opt-in hard revocation guarantee (docs/05): shared Redis URL holding
   * the IdP's deny-list. Set it and IamGuard adds one GET per request —
   * revoked sessions die cross-replica instantly, no broker lag. */
  sharedDenyListRedisUrl?: string;
}

@Module({})
export class IamSdkModule {
  static forRoot(options: IamSdkOptions): DynamicModule {
    const providers: Provider[] = [
      Reflector,
      DenyCacheService,
      {
        provide: IAM_GUARD_OPTIONS,
        useValue: {
          issuer: options.issuer,
          audience: options.resource,
          jwksUrl: new URL('/oidc/jwks', options.issuer).toString(),
        } satisfies IamGuardOptions,
      },
      // Opt-in shared deny-list client. ALWAYS provided (token): host
      // modules resolving IamGuard in their own injector need the binding;
      // unset option → null → the guard skips the extra lookup.
      {
        provide: SHARED_DENY_LIST,
        useFactory: () =>
          options.sharedDenyListRedisUrl ? new SharedDenyListClient(options.sharedDenyListRedisUrl) : null,
      },
      // Class provider: both @UseGuards(IamGuard) and app.get(IamGuard)
      // resolve through the injector (options arrive via @Inject token).
      IamGuard,
      {
        provide: IamOidcClientService,
        useFactory: () => new IamOidcClientService(options),
      },
      {
        provide: BrokerDriverToken,
        useFactory: () =>
          options.brokerUrl
            ? (new AmqpBrokerDriver(options.brokerUrl, options.service) satisfies BrokerDriver)
            : new MemoryBrokerDriver(),
      },
      {
        provide: IamBrokerService,
        inject: [BrokerDriverToken, DenyCacheService],
        useFactory: (driver: BrokerDriver, denyCache: DenyCacheService) =>
          new IamBrokerService(driver, denyCache, {
            service: options.service,
            serviceKey: options.serviceKey,
            idpKey: options.idpBrokerKey,
          }),
      },
      CatalogScannerService,
    ];

    return {
      module: IamSdkModule,
      controllers: [IamBackchannelController],
      providers,
      exports: [
        DenyCacheService,
        IamGuard,
        IAM_GUARD_OPTIONS, // @UseGuards(IamGuard) resolves in the HOST module's injector
        SHARED_DENY_LIST, // same reasoning — the guard's index-1 dependency
        IamOidcClientService,
        IamBrokerService,
        CatalogScannerService,
      ],
    };
  }
}

/**
 * Post-listen convenience: derive + publish the catalog from a running
 * HTTP server's router and start the heartbeat. Returns the stop handle.
 */
export async function startIamCatalogSync(
  scanner: CatalogScannerService,
  server: import('node:http').Server | import('node:https').Server,
): Promise<() => void> {
  scanner.extractRoutes(server);
  await scanner.publish();
  scanner.startHeartbeat();
  return () => scanner.stopHeartbeat();
}
