import { Module } from '@nestjs/common';
import { ClaimsService } from './services/claims.service.js';
import { ClaimsServiceContract } from './contracts/claims-service.contract.js';
import { ClaimCatalogController } from './controllers/claim-catalog.controller.js';
import { GrantController } from './controllers/grant.controller.js';

@Module({
  imports: [],
  controllers: [ClaimCatalogController, GrantController],
  providers: [{ provide: ClaimsServiceContract, useClass: ClaimsService }],
  exports: [ClaimsServiceContract],
})
export class ClaimsModule {}
