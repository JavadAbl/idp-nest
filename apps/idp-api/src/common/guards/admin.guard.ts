import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import { createLocalJWKSet, jwtVerify } from 'jose';
import * as fs from 'node:fs';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';
import { hasClaim } from '#common/utils/claims.js';
import { OidcConfigs } from '#common/config/configs/oidc.config.js';
import { Configs } from '#common/config/config.type.js';

/**
 * Route-level required admin claim. Use on a handler or a controller:
 *   @UseGuards(AdminGuard)
 *   @RequireAdminClaim(ADMIN_CLAIMS.users)
 * No marker ⇒ 'idp.admin' (full-admin token) is required.
 */
export const ADMIN_CLAIM_META = 'idp:admin-claim';

export const ADMIN_CLAIMS = {
  users: 'idp.admin.users',
  clients: 'idp.admin.clients',
  claims: 'idp.admin.claims',
  sessions: 'idp.admin.sessions',
} as const;

/**
 * Admin API authorization (docs/04, docs/05 — the IdP applies to its own
 * admin surface the same pattern the Phase 3 SDK ships for services):
 *
 * 1. Bearer JWT signed by THIS IdP (jwks.json, public members only)
 * 2. claims[] must cover the route's required claim via hasClaim() —
 *    dot-boundary prefix matching: 'idp.admin' covers every idp.admin.* route.
 * 3. sid must map to an ACTIVE registry session — the Session table acts
 *    as the deny-cache, so admin-forced logout takes effect on the admin's
 *    next request instantly, no waiting out the JWT exp.
 */
@Injectable()
export class AdminGuard implements CanActivate {
  private readonly logger = new Logger(AdminGuard.name);
  private readonly jwks: ReturnType<typeof createLocalJWKSet>;
  private readonly issuer: string;

  constructor(
    private readonly prisma: PrismaProvider,
    private readonly reflector: Reflector,
    configService: ConfigService<Configs>,
  ) {
    const oidcConfig = configService.getOrThrow<OidcConfigs>('oidc');
    const keyset = JSON.parse(fs.readFileSync(oidcConfig.jwksPath, 'utf-8')) as {
      keys: Array<Record<string, unknown>>;
    };
    // Public members only — `d` (EC private key) must never live in the guard.
    this.jwks = createLocalJWKSet({ keys: keyset.keys.map(({ d: _d, ...pub }) => pub) });
    this.issuer = oidcConfig.issuer;
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request & { admin?: AdminJwtPayload }>();

    const auth = request.headers.authorization;
    if (!auth?.startsWith('Bearer ')) {
      throw new UnauthorizedException('missing bearer token');
    }

    const payload = await this.verifyJwt(auth.slice('Bearer '.length));
    if (!payload.claims?.length) {
      throw new ForbiddenException('token carries no claims');
    }

    const required = this.requiredClaimFor(context);
    if (!hasClaim(payload.claims, required)) {
      throw new ForbiddenException(`missing '${required}'`);
    }

    // Deny-cache check: revoked session ⇒ the token dies with it.
    if (payload.sid) {
      const session = await this.prisma.session.findUnique({ where: { id: payload.sid } });
      if (!session || session.status !== 'active') {
        throw new UnauthorizedException('session revoked');
      }
    }

    request.admin = payload;
    return true;
  }

  private async verifyJwt(token: string): Promise<AdminJwtPayload> {
    try {
      const { payload } = await jwtVerify(token, this.jwks, {
        issuer: this.issuer,
        clockTolerance: 5,
      });
      return payload as unknown as AdminJwtPayload;
    } catch (err) {
      throw new UnauthorizedException(`invalid token: ${(err as Error).message}`);
    }
  }

  private requiredClaimFor(context: ExecutionContext): string {
    return (
      (this.reflector.get<string | undefined>(ADMIN_CLAIM_META, context.getHandler()) as string) ??
      (this.reflector.get<string | undefined>(ADMIN_CLAIM_META, context.getClass()) as string) ??
      'idp.admin' // no marker ⇒ full admin token required
    );
  }
}

export interface AdminJwtPayload {
  sub: string;
  sid?: string;
  claims?: string[];
}
