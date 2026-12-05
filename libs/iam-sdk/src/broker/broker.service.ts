import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type {
  BrokerEnvelope,
  SessionRevokedPayload,
  UserClaimsUpdatedPayload,
  CatalogSyncPayload,
  BrokerEventName,
} from '../envelope.js';
import {
  isEnvelopeFresh,
  signEnvelope,
  verifyEnvelopeSignature,
} from '../envelope.js';
import { DenyCacheService } from '../deny-cache.service.js';
import type { BrokerDriver } from './driver.js';
import { BrokerDriverToken } from './driver.js';

export interface IamBrokerServiceOptions {
  /** This service's registered client_id, e.g. 'demo-service'. NOT a namespace. */
  clientId: string;
  /** Broker key issued by the IdP (OidcClient.brokerKey) — signs outbound. */
  serviceKey: string;
  /** The IdP's public broker key — verifies iam.session.revoked etc. */
  idpKey: string;
}

/**
 * Service-side broker client (docs/04, docs/05):
 *
 * Outbound (signed with OUR key):
 *   - iam.claims.catalog.sync   ← catalog scanner at bootstrap + heartbeat
 *
 * Inbound (verified against the IdP's key, freshness-checked):
 *   - iam.session.revoked  → DenyCacheService (revoked sid set)
 *   - iam.user.claims.updated → DenyCacheService (claims version tick)
 *
 * There is no grant path: services declare which claims EXIST, the admin
 * console decides who holds them. The IdP rejects a grant attempt outright.
 */
@Injectable()
export class IamBrokerService implements OnModuleInit {
  private readonly logger = new Logger(IamBrokerService.name);

  constructor(
    @Inject(BrokerDriverToken) private readonly driver: BrokerDriver,
    private readonly denyCache: DenyCacheService,
    private readonly options: IamBrokerServiceOptions,
  ) {}

  /** Bind the driver's inbound channel; events land in the deny-cache. */
  onModuleInit(): void {
    this.driver.subscribe(async (envelope) => {
      if (!isEnvelopeFresh(envelope)) {
        this.logger.warn(`stale broker event dropped: ${envelope.event}`);
        return;
      }
      // IdP-emitted events carry client === null; anything else on this
      // channel is unexpected (we only bind iam.session.revoked / *.updated).
      // Loose on purpose: an envelope from a pre-rename IdP has no `client`
      // field at all (undefined) — it is still IdP-emitted, and revocations
      // must keep working across a rolling deploy. A client-published event
      // carries a clientId string and is dropped; if one ever slipped through
      // as undefined it would still fail the IdP-key signature check below.
      if (envelope.client != null) {
        this.logger.warn(`unexpected client-published event dropped: ${envelope.event}`);
        return;
      }
      if (!verifyEnvelopeSignature(envelope, this.options.idpKey)) {
        // Broker violation (docs/09 alerts): signature check failed — the
        // event is dropped AND paged via IAM_ALERT_WEBHOOK when configured.
        this.logger.error(`BROKER VIOLATION: bad signature on ${envelope.event} — dropped`);
        void alertWebhook({
          alert: 'broker event signature violation',
          event: envelope.event,
          emittedAt: envelope.emittedAt,
          at: new Date().toISOString(),
        });
        return;
      }
      switch (envelope.event) {
        case 'iam.session.revoked':
          this.denyCache.onSessionRevoked(envelope.payload as SessionRevokedPayload);
          break;
        case 'iam.user.claims.updated':
          this.denyCache.onClaimsUpdated(envelope.payload as UserClaimsUpdatedPayload);
          break;
        default:
          this.logger.warn(`unhandled broker event: ${envelope.event}`);
      }
    });
  }

  /** Publish this service's catalog (Event A) — scanner calls this. */
  async publishCatalogSync(claims: Array<{ claim: string; title?: string }>): Promise<void> {
    await this.publish('iam.claims.catalog.sync', { claims } satisfies CatalogSyncPayload);
  }

  private async publish(event: BrokerEventName, payload: unknown): Promise<void> {
    const envelope: BrokerEnvelope = {
      event,
      client: this.options.clientId, // registered client_id, not a namespace
      emittedAt: new Date().toISOString(),
      payload: payload as BrokerEnvelope['payload'],
    };
    envelope.signature = signEnvelope(envelope, this.options.serviceKey);
    await this.driver.publish(envelope);
  }
}

/** Fire-and-forget alert POST — an unreachable webhook must never matter. */
function alertWebhook(payload: Record<string, unknown>): void {
  const webhook = process.env.IAM_ALERT_WEBHOOK;
  if (!webhook) return;
  void fetch(webhook, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(3_000),
  }).catch(() => undefined);
}
