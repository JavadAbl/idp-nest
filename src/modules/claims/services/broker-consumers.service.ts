import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { BrokerService } from '#common/infrastructure/broker/broker.service.js';
import {
  BrokerEnvelope,
  CatalogSyncPayload,
  UserClaimsGrantedPayload,
  claimsBelongToNamespace,
} from '#common/infrastructure/broker/broker.contracts.js';
import { ClaimsServiceContract } from '../contracts/claims-service.contract.js';

/**
 * Registers the IdP-side consumers for service-published broker events
 * (docs/04 Events A + B). All security checks happen before any write:
 * the envelope was signature-verified + freshness-checked by BrokerService
 * (or rejected with an audit row); here we additionally enforce NAMESPACE
 * OWNERSHIP — the publisher may only touch its own `service.*` namespace,
 * no matter what the payload says.
 */
@Injectable()
export class BrokerConsumersService implements OnModuleInit {
  private readonly logger = new Logger(BrokerConsumersService.name);

  constructor(
    private readonly broker: BrokerService,
    private readonly claimsService: ClaimsServiceContract,
  ) {}

  onModuleInit(): void {
    this.broker.registerConsumer('iam.claims.catalog.sync', (env) => this.onCatalogSync(env));
    this.broker.registerConsumer('iam.user.claims.granted', (env) => this.onUserClaimsGranted(env));
  }

  private async onCatalogSync(envelope: BrokerEnvelope): Promise<void> {
    const service = envelope.service!;
    const { claims } = envelope.payload as CatalogSyncPayload;
    if (!Array.isArray(claims) || claims.length === 0) throw new Error('empty claims array');

    // Rule 1 re-check: catalog keys must live in the publisher's namespace.
    for (const { key } of claims) {
      if (!claimsBelongToNamespace([key], service)) {
        throw new Error(`catalog key '${key}' is outside '${service}' namespace`);
      }
    }

    const result = await this.claimsService.claimsCatalogSync(service, claims);
    this.logger.log(
      `catalog sync from '${service}': ${result.created} new (pending), ${result.refreshed} refreshed`,
    );
  }

  private async onUserClaimsGranted(envelope: BrokerEnvelope): Promise<void> {
    const service = envelope.service!;
    const payload = envelope.payload as UserClaimsGrantedPayload;
    if (!payload.user?.sub || !Array.isArray(payload.claims)) throw new Error('malformed payload');
    if (!claimsBelongToNamespace(payload.claims, service)) {
      throw new Error(`grant list contains keys outside '${service}' namespace`);
    }

    await this.claimsService.claimsBrokerGrant(
      service,
      payload.user.sub,
      payload.claims,
      payload.grantedBy,
      payload.reason,
    );
    this.logger.log(
      `runtime binding from '${service}': ${payload.claims.length} claim(s) → user ${payload.user.sub}`,
    );
  }
}
