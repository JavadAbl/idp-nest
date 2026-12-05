import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { BrokerService } from '#common/infrastructure/broker/broker.service.js';
import {
  BrokerEnvelope,
  CatalogSyncPayload,
  PublisherIdentity,
} from '#common/infrastructure/broker/broker.contracts.js';
import { isValidBareClaim, qualifyClaim } from '#common/utils/claims.js';
import { ClaimsServiceContract } from '../contracts/claims-service.contract.js';

/**
 * Registers the IdP-side consumer for the client-published catalog event
 * (docs/04 Event A).
 *
 * The division of responsibility is deliberate:
 * - the CLIENT declares what it exposes, as bare `controller/action` claims;
 * - the IDP owns the namespace. It prefixes every claim with the service
 *   name from the VERIFIED OidcClient row (publisher.serviceNamespace), so a
 *   client cannot reach another service's namespace even if it tries.
 *
 * A dotted claim (e.g. `inventory.products.list`) is rejected outright rather
 * than quietly reinterpreted: the client is not allowed to name a namespace
 * at all.
 *
 * There is deliberately NO grants consumer: `iam.user.claims.granted` is
 * denied at the broker boundary (DENIED_SERVICE_EVENTS). Services declare
 * the catalog; only the admin console binds claims to users.
 */
@Injectable()
export class BrokerConsumersService implements OnModuleInit {
  private readonly logger = new Logger(BrokerConsumersService.name);

  constructor(
    private readonly broker: BrokerService,
    private readonly claimsService: ClaimsServiceContract,
  ) {}

  onModuleInit(): void {
    this.broker.registerConsumer('iam.claims.catalog.sync', (env, publisher) =>
      this.onCatalogSync(env, publisher),
    );
  }

  private async onCatalogSync(
    envelope: BrokerEnvelope,
    publisher: PublisherIdentity,
  ): Promise<void> {
    const { claims } = envelope.payload as CatalogSyncPayload;
    if (!Array.isArray(claims) || claims.length === 0) throw new Error('empty claims array');

    // Strict format: `controller/action` only. Reject the whole event on the
    // first violation — a client trying to supply a namespace is a policy
    // violation, not something to filter and forget.
    const entries: Array<{ key: string; title?: string }> = [];
    for (const { claim, title } of claims) {
      if (!isValidBareClaim(claim)) {
        throw new Error(
          `malformed claim '${claim}' — expected 'controller/action' with no service prefix (the IdP supplies it)`,
        );
      }
      // The namespace is composed HERE, from the verified publisher row.
      entries.push({ key: qualifyClaim(publisher.serviceNamespace, claim), title });
    }

    const result = await this.claimsService.claimsCatalogSync(
      publisher.serviceNamespace,
      entries,
    );
    this.logger.log(
      `catalog sync from '${publisher.clientId}' (${publisher.serviceNamespace}): ` +
        `${result.created} new, ${result.refreshed} refreshed, ` +
        `${result.reopened} reopened, ${result.retired} retired`,
    );
  }
}
