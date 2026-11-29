import { Module } from '@nestjs/common';
import { IamSdkModule, CatalogScannerService } from '@idp/iam-sdk';
import { loadConfig, type DemoConfig } from './app.config.js';
import { AuthController } from './controllers/auth.controller.js';
import { ProductsController } from './controllers/products.controller.js';
import { ReportsController } from './controllers/reports.controller.js';
import { TeamController } from './controllers/team.controller.js';

/**
 * Inventory demo service — a client wired with the SDK.
 *
 * The IAM surface of this entire service is @RequireClaim decorators plus
 * the config below: no bespoke auth code anywhere.
 */
@Module({
  imports: [
    IamSdkModule.forRoot({
      issuer: loadConfig().issuer,
      resource: loadConfig().resource,
      clientId: loadConfig().clientId,
      clientSecret: loadConfig().clientSecret,
      redirectUri: loadConfig().redirectUri,
      service: loadConfig().service,
      serviceKey: loadConfig().serviceKey,
      idpBrokerKey: loadConfig().idpBrokerKey,
      brokerUrl: loadConfig().brokerUrl,
      // Opt-in hard revocation guarantee (docs/05): point the guard at the
      // same Redis the IdP writes its shared deny-list to. Unset in dev →
      // the guard runs on the broker-fed local deny-cache alone.
      sharedDenyListRedisUrl: loadConfig().sharedDenyListRedisUrl,
    }),
  ],
  controllers: [AuthController, ProductsController, ReportsController, TeamController],
})
export class AppModule {
  /** Populated at construction; main.ts uses it for the post-listen catalog sync. */
  static catalogScanner?: CatalogScannerService;

  constructor(scanner: CatalogScannerService) {
    AppModule.catalogScanner = scanner;
  }
}

export type { DemoConfig };
