import { Module } from '@nestjs/common';
import { SessionRegistryService } from './services/session-registry.service.js';
import { SessionRegistryContract } from './contracts/session-registry.contract.js';
import { SessionController } from './controllers/session.controller.js';
import { OidcModule } from '#common/libs/oidc/oidc.module.js';

@Module({
  imports: [OidcModule],
  controllers: [SessionController],
  providers: [SessionRegistryService, { provide: SessionRegistryContract, useExisting: SessionRegistryService }],
  exports: [SessionRegistryContract],
})
export class SessionModule {}
