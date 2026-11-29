import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as fs from 'node:fs';
import { SignJWT, importJWK } from 'jose';
import type { CryptoKey } from 'jose';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';
import { SecurityEventService } from './security-event.service.js';
import { Configs } from '#common/config/config.type.js';

/**
 * Back-channel logout (docs/05, docs/09 Phase 4): when a session dies, the
 * IdP POSTs `logout_token=<JWT>` to every backchannelLogoutUri registered
 * on the session's clients. The token is an RS256 JWT signed with THIS
 * IdP's key (verifiable against /oidc/jwks — the same trust root as access
 * tokens) carrying { iss, aud: clientId, sid, sub, events: {backchannel-logout} }.
 *
 * Delivery is best-effort per URI: failures are audited, never thrown — a
 * dead service must not block a revoke. Services that miss the push still
 * recover via the broker event / short deny-cache TTL (docs/05 layering).
 */
@Injectable()
export class BackchannelLogoutService {
  private readonly logger = new Logger(BackchannelLogoutService.name);
  private signingKey?: CryptoKey;
  private keyKid?: string;

  constructor(
    private readonly prisma: PrismaProvider,
    private readonly securityEvents: SecurityEventService,
    private readonly configService: ConfigService<Configs>,
  ) {}

  /** Notify every backchannelLogoutUri of the given session's clients. */
  async notifySessionRevoked(session: {
    id: string;
    userId: string;
    clientIds: string;
  }): Promise<void> {
    let clientIds: string[] = [];
    try {
      clientIds = JSON.parse(session.clientIds) as string[];
    } catch {
      clientIds = [];
    }

    for (const clientId of clientIds) {
      const client = await this.prisma.oidcClient.findUnique({ where: { clientId } });
      let uris: string[] = [];
      try {
        uris = client ? (JSON.parse(client.backchannelLogoutUris) as string[]) : [];
      } catch {
        uris = [];
      }
      for (const uri of uris) {
        const result = await this.deliver(uri, clientId, session.id, session.userId);
        await this.securityEvents.record({
          type: 'backchannel_logout',
          userId: session.userId,
          detail: { uri, clientId, sid: session.id, ...result },
        });
      }
    }
  }

  /** POST the logout_token; returns the audit detail. Never throws. */
  private async deliver(
    uri: string,
    clientId: string,
    sid: string,
    userId: string,
  ): Promise<{ delivered: boolean; status?: number; error?: string }> {
    try {
      const token = await this.signLogoutToken(clientId, sid, userId);
      const res = await fetch(uri, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ logout_token: token }),
        signal: AbortSignal.timeout(5_000),
      });
      return { delivered: res.ok, status: res.status };
    } catch (err) {
      this.logger.warn(`back-channel logout to ${uri} failed: ${String(err)}`);
      return { delivered: false, error: String(err).slice(0, 200) };
    }
  }

  /** ES256 logout_token signed with the IdP's own key (JWKS trust root —
   * the same keystore/algorithm the provider signs access tokens with). */
  private async signLogoutToken(clientId: string, sid: string, sub: string): Promise<string> {
    const { key, kid } = await this.getKey();
    return new SignJWT({
      events: { 'http://schemas.openid.net/event/backchannel-logout': {} },
      sid,
    })
      .setProtectedHeader({ alg: 'ES256', kid })
      .setIssuer(this.issuer())
      .setAudience(clientId)
      .setSubject(sub)
      .setIssuedAt()
      .setJti(crypto.randomUUID())
      .setExpirationTime('2m')
      .sign(key);
  }

  private issuer(): string {
    return this.configService.getOrThrow<{ issuer: string }>('oidc').issuer;
  }

  /** Load the first RSA signing key (private material) from the keystore. */
  private async getKey(): Promise<{ key: CryptoKey; kid: string }> {
    if (this.signingKey && this.keyKid) return { key: this.signingKey, kid: this.keyKid };
    const path = this.configService.getOrThrow<{ jwksPath: string }>('oidc').jwksPath;
    const jwks = JSON.parse(fs.readFileSync(path, 'utf-8')) as {
      keys: Array<Record<string, unknown>>;
    };
    const candidate = jwks.keys.find((k) => k.kty === 'EC' && k.use === 'sig' && k.d);
    if (!candidate) throw new Error('no private EC signing key in keystore');
    const kid = String(candidate.kid ?? 'idp-key');
    this.signingKey = (await importJWK(candidate, 'ES256')) as CryptoKey;
    this.keyKid = kid;
    return { key: this.signingKey, kid };
  }
}
