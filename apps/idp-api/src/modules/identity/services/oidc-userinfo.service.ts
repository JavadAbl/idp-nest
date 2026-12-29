import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createLocalJWKSet, jwtVerify } from 'jose';
import type { Request, Response } from 'express';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';
import { OidcConfigs, publicJwks } from '#common/config/configs/oidc.config.js';
import { Configs } from '#common/config/config.type.js';
import { UsersServiceContract } from '#modules/user/contracts/user-service.contract.js';

/**
 * `/oidc/me` — the OIDC UserInfo endpoint.
 *
 * WHY THIS IS NOT THE PROVIDER'S OWN USERINFO
 * oidc-provider refuses any access token that carries an `aud`
 * (lib/actions/userinfo.js, validateAudience) because RFC 9068 assumes that
 * audience addresses a downstream resource that is not the IdP. This IdP
 * issues ONLY resource-indicator JWTs — `aud` is always
 * `<issuer>/rs/<namespace>` — so the built-in endpoint rejects every token it
 * ever minted. Discovery still advertises `userinfo_endpoint`, so a
 * standards-based client calls it after the code exchange and gets a 401.
 *
 * The token here is the client's own authorization grant at the IdP, so
 * validating it locally (signature + issuer + expiry) is the same trust
 * decision the provider would make for an audience-less token; the audience
 * simply names the service the token is also good for.
 *
 * Mounted by mount-oidc-provider() BEFORE the provider handler, because the
 * provider is registered ahead of the Nest router.
 */
interface OidcTokenPayload {
  sub?: string;
  sid?: string;
  scope?: string;
  aud?: string | string[];
}

const PROFILE_CLAIMS = ['preferred_username', 'name', 'auth_source'] as const;

@Injectable()
export class OidcUserinfoService {
  private readonly logger = new Logger(OidcUserinfoService.name);
  private readonly jwks: ReturnType<typeof createLocalJWKSet>;
  private readonly issuer: string;

  constructor(
    private readonly prisma: PrismaProvider,
    private readonly usersService: UsersServiceContract,
    configService: ConfigService<Configs>,
  ) {
    const oidc = configService.getOrThrow<OidcConfigs>('oidc');
    // Public members only — the private `d` never leaves the keystore.
    this.jwks = createLocalJWKSet(publicJwks(oidc.jwks));
    this.issuer = oidc.issuer;
  }

  /** Express handler; also usable directly in tests. */
  handle = async (req: Request, res: Response): Promise<void> => {
    const token = bearerFrom(req);
    if (!token) {
      unauthorized(res, this.issuer, 'invalid_request', 'missing bearer token');
      return;
    }

    let payload: OidcTokenPayload;
    try {
      const verified = await jwtVerify(token, this.jwks, { issuer: this.issuer, clockTolerance: 5 });
      payload = verified.payload as OidcTokenPayload;
    } catch (err) {
      this.logger.debug(`userinfo: token rejected: ${String(err)}`);
      unauthorized(res, this.issuer, 'invalid_token', 'invalid token provided');
      return;
    }

    // RFC 6750 §3.1: calling UserInfo without the openid scope is a scope
    // failure, not an authentication failure.
    const scopes = new Set((payload.scope ?? '').split(' ').filter(Boolean));
    if (!scopes.has('openid')) {
      res
        .status(403)
        .set('WWW-Authenticate', `Bearer realm="${this.issuer}", error="insufficient_scope", scope="openid"`)
        .json({ error: 'insufficient_scope', error_description: 'access token missing openid scope' });
      return;
    }

    // Same deny-cache rule as AdminGuard: a revoked session kills its tokens
    // immediately instead of waiting out `exp`.
    if (payload.sid) {
      const session = await this.prisma.session.findUnique({ where: { id: payload.sid } });
      if (!session || session.status !== 'active') {
        unauthorized(res, this.issuer, 'invalid_token', 'session revoked');
        return;
      }
    }

    const user = payload.sub ? await this.usersService.userGetById(payload.sub) : null;
    // Two independent gates, same rule as the login path (docs/03): `status`
    // is the admin's intent, `adEnabled` is the directory's state as of the
    // last sync. A user disabled in AD must not get userinfo even with a
    // not-yet-expired token.
    if (!user || user.status !== 'active' || user.adEnabled === false) {
      unauthorized(res, this.issuer, 'invalid_token', 'associated account not found');
      return;
    }

    // Per-namespace gate (docs/06): the access token is aud-bound to the
    // service namespace it was minted for. A disabled membership in THAT
    // namespace must reject userinfo just like a globally disabled account.
    const namespace = resourceNamespace(payload.aud);
    if (namespace) {
      const membership = await this.prisma.userNamespace.findUnique({
        where: { userId_service: { userId: user.id, service: namespace } },
        select: { status: true },
      });
      if (membership?.status !== 'active') {
        unauthorized(res, this.issuer, 'invalid_token', 'associated account not found');
        return;
      }
    }

    const body: Record<string, unknown> = { sub: user.id };
    if (scopes.has('profile')) {
      for (const claim of PROFILE_CLAIMS) {
        body[claim] = this.claimValue(claim, user);
      }
    }
    if (scopes.has('email') && user.email) body.email = user.email;

    res.status(200).set('Cache-Control', 'no-store').json(body);
  };

  private claimValue(
    claim: (typeof PROFILE_CLAIMS)[number],
    user: { username: string; displayName: string | null; source: string },
  ): string {
    switch (claim) {
      case 'preferred_username':
        return user.username;
      case 'name':
        return user.displayName ?? user.username;
      case 'auth_source':
        return user.source;
    }
  }
}

/** Extract the service namespace from an access-token audience
 *  (`<issuer>/rs/<namespace>`). Null when the token carries no resource
 *  audience (nothing to gate on). */
function resourceNamespace(aud: string | string[] | undefined): string | null {
  if (aud === undefined) return null;
  const values = Array.isArray(aud) ? aud : [aud];
  for (const value of values) {
    const marker = '/rs/';
    const idx = value.indexOf(marker);
    if (idx >= 0) return value.slice(idx + marker.length);
  }
  return null;
}

/** Extract the bearer token from an Authorization header (or form body). */
function bearerFrom(req: Request): string | null {
  const header = req.headers.authorization;
  if (typeof header === 'string') {
    const match = /^Bearer +(.+)$/i.exec(header.trim());
    if (match) return match[1]!.trim();
  }
  // RFC 6750 permits POST + form field for userinfo.
  const body = req.body as { access_token?: unknown } | undefined;
  if (typeof body?.access_token === 'string' && body.access_token) return body.access_token;
  return null;
}

function unauthorized(res: Response, realm: string, error: string, description: string): void {
  res
    .status(401)
    .set('WWW-Authenticate', `Bearer realm="${realm}", error="${error}", error_description="${description}"`)
    .json({ error, error_description: description });
}
