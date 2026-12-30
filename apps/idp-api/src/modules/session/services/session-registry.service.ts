import { Injectable, Logger } from '@nestjs/common';
import { Inject } from '@nestjs/common';
import type { OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { Provider } from 'oidc-provider';
import { OIDC_PROVIDER } from '#common/libs/oidc/oidc.module.js';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';
import { BrokerService } from '#common/infrastructure/broker/broker.service.js';
import { BROKER_IDP_KEY } from '#common/infrastructure/broker/broker.module.js';
import { SessionRegistryContract } from '../contracts/session-registry.contract.js';

/** clientIds column is a JSON array string; tolerate malformed rows (default '[]'). */
function parseClientIds(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}
import { BackchannelLogoutService } from '#modules/security/services/backchannel-logout.service.js';
import { SharedDenyListService } from '#modules/security/services/shared-deny-list.service.js';
import { SecurityEventService } from '#modules/security/services/security-event.service.js';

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
export class SessionRegistryService extends SessionRegistryContract implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SessionRegistryService.name);

  /** How often the registry reconciles rows whose Redis session has lapsed. */
  private static readonly SWEEP_INTERVAL_MS = 5 * 60_000;

  private sweepTimer?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaProvider,
    @Inject(OIDC_PROVIDER) private readonly provider: Provider,
    private readonly broker: BrokerService,
    @Inject(BROKER_IDP_KEY) private readonly brokerIdpKey: string,
    private readonly backchannel: BackchannelLogoutService,
    private readonly securityEvents: SecurityEventService,
    private readonly sharedDenyList: SharedDenyListService,
  ) {
    super();
  }

  /**
   * Reconcile the registry on a timer. Every replica schedules it; the sweep
   * is an idempotent UPDATE keyed on `expiresAt`, so overlapping runs are
   * harmless (see sessionSweepExpired).
   */
  onModuleInit(): void {
    this.sweepTimer = setInterval(
      () => void this.sessionSweepExpired().catch(() => undefined),
      SessionRegistryService.SWEEP_INTERVAL_MS,
    );
    this.sweepTimer.unref?.(); // never hold the process open for a sweep
  }

  onModuleDestroy(): void {
    if (this.sweepTimer) clearInterval(this.sweepTimer);
  }

  async sessionUpsert(session: {
    id: string;
    userId: string;
    clientIds?: string[];
    ip?: string;
    userAgent?: string;
    expiresAt: Date;
  }): Promise<void> {
    // The provider's session payload carries no request metadata — enrich
    // ip/UA from the login-time audit event when absent, so the admin
    // session view shows device + origin honestly.
    if (!session.ip || !session.userAgent) {
      const lastLogin = await this.prisma.securityEvent.findFirst({
        where: { type: 'login_succeeded', userId: session.userId },
        orderBy: { createdAt: 'desc' },
      });
      if (lastLogin) {
        session = {
          ...session,
          ip: session.ip ?? lastLogin.ip ?? undefined,
          userAgent:
            session.userAgent ??
            ((): string | undefined => {
              try {
                return (JSON.parse(lastLogin.detail) as { userAgent?: string }).userAgent ?? undefined;
              } catch {
                return undefined;
              }
            })(),
        };
      }
    }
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
    // updateMany tolerates the row vanishing between the read and this write
    // (admin delete / test teardown) — a gone session needs no touch, and the
    // provider hook calls this fire-and-forget (never an unhandled rejection).
    await this.prisma.session.updateMany({
      where: { id: sessionId },
      data: { clientIds: JSON.stringify(next), lastRefreshAt: new Date() },
    });
  }

  async sessionGetActive(userId?: string) {
    const sessions = await this.prisma.session.findMany({
      where: {
        status: 'active',
        // Expiry is checked here too, not only in the sweeper: "active" must
        // mean alive at read time, otherwise a lapsed row stays on the admin
        // page until the next sweep tick.
        expiresAt: { gt: new Date() },
        ...(userId ? { userId } : {}),
      },
      orderBy: { lastRefreshAt: 'desc' },
    });
    // clientIds is a JSON-string column; parse it here so every API consumer
    // (sessions + sessions/online) gets a real array instead of '["a","b"]'.
    return sessions.map((s) => ({ ...s, clientIds: parseClientIds(s.clientIds) }));
  }

  /**
   * Flip lapsed rows to `expired` (the model's third terminal state).
   *
   * Why this exists at all: the protocol session lives in Redis and disappears
   * on its own TTL, but the Postgres registry is the admin console's source of
   * truth and nothing writes to it when a session merely lapses. Without this,
   * dead sessions stay `active` forever and the online counts drift.
   *
   * One idempotent UPDATE, so every replica may run it — no distributed lock
   * (contrast AdSyncService, where overlapping runs duplicate real work).
   */
  async sessionSweepExpired(): Promise<number> {
    const { count } = await this.prisma.session.updateMany({
      where: { status: 'active', expiresAt: { lte: new Date() } },
      data: { status: 'expired' },
    });
    if (count > 0) this.logger.log(`${count} expired session(s) marked`);
    return count;
  }

  async sessionRevoke(sessionId: string, revokedBy: string): Promise<string[]> {
    const session = await this.prisma.session.findUnique({ where: { id: sessionId } });
    // Only a live session can be revoked; `expired` is already terminal.
    if (!session || session.status !== 'active') return [];

    await this.prisma.session.update({
      where: { id: sessionId },
      data: { status: 'revoked', revokedBy, revokedAt: new Date() },
    });

    // Destroy the provider-side session — kills silent SSO (the user's next
    // attempt re-triggers the login prompt).
    const providerSession = await this.provider.Session.findByUid(sessionId).catch(() => undefined);
    if (providerSession) {
      // Sweep every grant the session authorized (payload.authorizations:
      // clientId → { grantId }) BEFORE destroying — revokeByGrantId drops
      // the refresh tokens and access tokens hanging off those grants.
      // Without this, a revoked session could silently refresh (docs/05).
      const authorizations = (providerSession as unknown as {
        authorizations?: Record<string, { grantId?: string }>;
      }).authorizations;
      for (const auth of Object.values(authorizations ?? {})) {
        if (!auth?.grantId) continue;
        // Model classes expose static revokeByGrantId — sweeps the whole
        // token family (rotated refresh tokens included).
        await Promise.all([
          this.provider.AccessToken.revokeByGrantId(auth.grantId),
          this.provider.RefreshToken.revokeByGrantId(auth.grantId),
          this.provider.AuthorizationCode.revokeByGrantId(auth.grantId),
        ]).catch((err) => this.logger.warn(`grant ${auth.grantId} sweep failed: ${err}`));
      }
      await providerSession.destroy().catch((err) => this.logger.warn(`session destroy failed: ${err}`));
    }

    // Back-channel logout (docs/05): POST a signed logout_token to every
    // backchannelLogoutUri registered on this session's clients. Best-effort,
    // audited — runs before the broker publish so receivers observe the
    // already-revoked state.
    await this.backchannel.notifySessionRevoked(session).catch((err) =>
      this.logger.warn(`back-channel logout delivery failed: ${err}`),
    );

    // Shared deny-list (docs/05 hard guarantee): visible to every replica's
    // opt-in guard check the moment this lands — no broker-lag window.
    await this.sharedDenyList.addSid(sessionId);

    // Notify services: their deny-caches key on sid (docs/05 revocation flow).
    // Publish AFTER the local revoke so subscribers racing back to the IdP
    // already observe the revoked state.
    await this.broker
      .publish('iam.session.revoked', { sid: sessionId, sub: session.userId }, this.brokerIdpKey)
      .catch((err) => this.logger.error(`iam.session.revoked publish failed: ${err}`));

    await this.securityEvents.record({
      type: 'session_revoked',
      userId: session.userId,
      detail: { sessionId, revokedBy, ip: session.ip },
    });

    this.logger.log(`session ${sessionId} revoked by ${revokedBy}`);
    return [sessionId];
  }

  /**
   * RP-initiated logout ("yes, sign out"): oidc-provider has already revoked
   * every grant in the session and destroyed the Redis session, but it calls
   * no IdP hook — so without this the registry row stays `active`, no audit
   * event is written, the deny paths are not primed, and services get no
   * iam.session.revoked. Reconcile the durable registry the same way an admin
   * revoke does so the console + services observe the sign-out immediately.
   *
   * Idempotent: an admin revoke (`sessionRevoke`) flips the row to `revoked`
   * BEFORE destroying the provider session (whose destroy fires this hook), so
   * that path's own hooks win and this is a no-op for it.
   */
  async sessionEnded(sessionId: string, userId: string): Promise<void> {
    const session = await this.prisma.session.findUnique({ where: { id: sessionId } });
    if (!session || session.status !== 'active') return;

    await this.prisma.session.update({
      where: { id: sessionId },
      data: { status: 'revoked', revokedBy: 'end-session', revokedAt: new Date() },
    });

    // Back-channel logout to every registered URI (all of them — the IdP's own
    // fan-out, not the provider's single-URI path).
    await this.backchannel.notifySessionRevoked(session).catch((err) =>
      this.logger.warn(`back-channel logout delivery failed: ${err}`),
    );

    // Shared deny-list (docs/05 hard guarantee): visible to every replica's
    // opt-in guard check the moment this lands — no broker-lag window.
    await this.sharedDenyList.addSid(sessionId);

    // Notify services' deny-caches (they key on sid).
    await this.broker
      .publish('iam.session.revoked', { sid: sessionId, sub: userId }, this.brokerIdpKey)
      .catch((err) => this.logger.error(`iam.session.revoked publish failed: ${err}`));

    await this.securityEvents.record({
      type: 'session_revoked',
      userId,
      detail: { sessionId, revokedBy: 'end-session', ip: session.ip },
    });

    this.logger.log(`session ${sessionId} ended at the IdP (RP-initiated logout)`);
  }

  /** Audit hook for provider-driven grant-family revocations (replay etc.). */
  async recordGrantRevoked(grantId: string, accountId?: string): Promise<void> {
    await this.securityEvents.record({
      type: 'token_family_revoked',
      userId: accountId,
      detail: { grantId, reason: 'oidc-provider grant.revoked (reuse detection or user revocation)' },
    });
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
