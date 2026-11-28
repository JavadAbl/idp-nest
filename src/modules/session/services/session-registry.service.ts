import { Injectable, Logger } from '@nestjs/common';
import { Inject } from '@nestjs/common';
import type { Provider } from 'oidc-provider';
import { OIDC_PROVIDER } from '#common/libs/oidc/oidc.module.js';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';
import { BrokerService } from '#common/infrastructure/broker/broker.service.js';
import { BROKER_IDP_KEY } from '#common/infrastructure/broker/broker.module.js';
import { SessionRegistryContract } from '../contracts/session-registry.contract.js';

/**
 * The "who's logged in" registry + revocation flows (docs/05).
 *
 * The oidc-provider Session model id IS the uid — the same value we put in
 * the JWT `sid` claim — so services' deny-caches key on exactly what this
 * registry revokes. Revoking also destroys the provider-side session (the
 * user's next silent SSO attempt re-triggers the login prompt) and sweeps
 * grants/tokens via the adapter, then publishes `iam.session.revoked`
 * `{ sid, sub }` on the broker so services' deny-caches update in seconds.
 */
@Injectable()
export class SessionRegistryService extends SessionRegistryContract {
  private readonly logger = new Logger(SessionRegistryService.name);

  constructor(
    private readonly prisma: PrismaProvider,
    @Inject(OIDC_PROVIDER) private readonly provider: Provider,
    private readonly broker: BrokerService,
    @Inject(BROKER_IDP_KEY) private readonly brokerIdpKey: string,
  ) {
    super();
  }

  async sessionUpsert(session: {
    id: string;
    userId: string;
    clientIds?: string[];
    ip?: string;
    userAgent?: string;
    expiresAt: Date;
  }): Promise<void> {
    await this.prisma.session.upsert({
      where: { id: session.id },
      update: { lastRefreshAt: new Date(), expiresAt: session.expiresAt },
      create: {
        id: session.id,
        userId: session.userId,
        clientIds: JSON.stringify(session.clientIds ?? []),
        ip: session.ip,
        userAgent: session.userAgent,
        status: 'active',
        expiresAt: session.expiresAt,
      },
    });
  }

  async sessionTouch(sessionId: string, clientId: string): Promise<void> {
    const session = await this.prisma.session.findUnique({ where: { id: sessionId } });
    if (!session) return;
    const clientIds: string[] = JSON.parse(session.clientIds);
    const next = clientIds.includes(clientId) ? clientIds : [...clientIds, clientId];
    await this.prisma.session.update({
      where: { id: sessionId },
      data: { clientIds: JSON.stringify(next), lastRefreshAt: new Date() },
    });
  }

  async sessionGetActive(userId?: string) {
    return this.prisma.session.findMany({
      where: { status: 'active', ...(userId ? { userId } : {}) },
      orderBy: { lastRefreshAt: 'desc' },
    });
  }

  async sessionRevoke(sessionId: string, revokedBy: string): Promise<string[]> {
    const session = await this.prisma.session.findUnique({ where: { id: sessionId } });
    if (!session || session.status === 'revoked') return [];

    await this.prisma.session.update({
      where: { id: sessionId },
      data: { status: 'revoked', revokedBy, revokedAt: new Date() },
    });

    // Destroy the provider-side session — kills silent SSO + all grants/tokens
    // tied to it via the adapter (memory adapter sweeps by uid & grantId).
    const providerSession = await this.provider.Session.findByUid(sessionId).catch(() => undefined);
    if (providerSession) {
      await providerSession.destroy().catch((err) => this.logger.warn(`session destroy failed: ${err}`));
    }

    // Notify services: their deny-caches key on sid (docs/05 revocation flow).
    // Publish AFTER the local revoke so subscribers racing back to the IdP
    // already observe the revoked state.
    await this.broker
      .publish('iam.session.revoked', { sid: sessionId, sub: session.userId }, this.brokerIdpKey)
      .catch((err) => this.logger.error(`iam.session.revoked publish failed: ${err}`));

    this.logger.log(`session ${sessionId} revoked by ${revokedBy}`);
    return [sessionId];
  }

  async sessionRevokeAllForUser(userId: string, revokedBy: string): Promise<string[]> {
    const active = await this.sessionGetActive(userId);
    const revoked: string[] = [];
    for (const session of active) {
      revoked.push(...(await this.sessionRevoke(session.id, revokedBy)));
    }
    return revoked;
  }
}
