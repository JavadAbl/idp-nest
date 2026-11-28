import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { Logger } from '@nestjs/common';
import { AppModule } from './app.module.js';
import { loadConfig } from './app.config.js';
import { IamGuard, startIamCatalogSync } from '@idp/iam-sdk';

/**
 * Boot the demo service: global IamGuard + (after listen) the catalog sync
 * that derives this service's claim catalog from its @RequireClaim
 * decorators and publishes it to the IdP.
 */
async function bootstrap(): Promise<void> {
  const config = loadConfig();
  const app = await NestFactory.create(AppModule);
  app.setGlobalPrefix('api');
  app.useGlobalGuards(app.get(IamGuard));

  await app.listen(config.port, '0.0.0.0');
  const server = app.getHttpServer();

  // Derive + publish the catalog from the decorators; hourly heartbeat.
  await startIamCatalogSync(AppModule.catalogScanner!, server);

  new Logger('Bootstrap').log(`inventory-demo listening on :${config.port} (api prefix /api)`);
}

void bootstrap();
