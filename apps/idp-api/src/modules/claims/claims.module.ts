import { Module } from '@nestjs/common';
import { ClaimsService } from './services/claims.service.js';
import { EffectiveClaimsService } from './services/effective-claims.service.js';
import { ClaimsServiceContract } from './contracts/claims-service.contract.js';
import { ClaimCatalogController } from './controllers/claim-catalog.controller.js';
import { GrantController } from './controllers/grant.controller.js';
import { BulkGrantController } from './controllers/bulk-grant.controller.js';
import { BundleController } from './controllers/bundle.controller.js';
import { BundleService } from './services/bundle.service.js';
import { BrokerConsumersService } from './services/broker-consumers.service.js';
import { NamespaceService } from './services/namespace.service.js';
import { BrokerModule } from '#common/infrastructure/broker/broker.module.js';

@Module({
  imports: [BrokerModule],
  controllers: [ClaimCatalogController, GrantController, BulkGrantController, BundleController],
  providers: [
    { provide: ClaimsServiceContract, useClass: ClaimsService },
    EffectiveClaimsService,
    BundleService,
    NamespaceService,
    // onModuleInit registers the iam.claims.catalog.sync consumer with the
    // BrokerService (docs/04 Event A). Services never grant claims — the
    // console does — so there is no grants consumer.
    BrokerConsumersService,
  ],
  exports: [ClaimsServiceContract, NamespaceService, BundleService],
})
export class ClaimsModule {}
