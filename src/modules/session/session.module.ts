import { Module, OnModuleInit, Inject } from '@nestjs/common';
import type { Provider } from 'oidc-provider';
import { SessionRegistryService } from './services/session-registry.service.js';
import { SessionRegistryContract } from './contracts/session-registry.contract.js';
import { SessionController } from './controllers/session.controller.js';
import { OidcModule, OIDC_PROVIDER } from '#common/libs/oidc/oidc.module.js';
import { BrokerModule } from '#common/infrastructure/broker/broker.module.js';
import { BrokerService } from '#common/infrastructure/broker/broker.service.js';
import { registerSessionRegistryHook } from '#common/libs/oidc/oidc-provider.factory.js';

@Module({
  imports: [OidcModule, BrokerModule],
  controllers: [SessionController],
  providers: [SessionRegistryService, { provide: SessionRegistryContract, useExisting: SessionRegistryService }],
  exports: [SessionRegistryContract],
})
export class SessionModule implements OnModuleInit {
  constructor(
    private readonly registry: SessionRegistryService,
    @Inject(OIDC_PROVIDER) private readonly provider: Provider,
    private readonly broker: BrokerService,
  ) {}

  /**
   * Bind the provider's session.saved event to the registry (post-DI, so
   * OidcModule stays free of a SessionModule import — no DI cycle), and
   * connect the broker driver's inbound channel now that every module has
   * registered its consumers (ClaimsModule's onModuleInit ran first — it is
   * imported before SessionModule in AppModule).
   */
  onModuleInit(): void {
    registerSessionRegistryHook(this.provider, this.registry);
    this.broker.bindDriver();
  }
}
