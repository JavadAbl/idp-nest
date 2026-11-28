import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { hasClaim } from './claims.js';
import { REQUIRE_CLAIM_META } from './require-claim.decorator.js';
import { DenyCacheService } from './deny-cache.service.js';

/** What the SDK attaches to the request on success. */
export interface IamRequestContext {
  sub: string;
  sid?: string;
  claims: string[];
}

export type IamRequest = Request & { iam?: IamRequestContext };

/**
 * Service-side enforcement (docs/04, docs/05):
 *
 * 1. Bearer JWT verified against the IdP's JWKS endpoint (fetched over HTTPS,
 *    cached by jose) — iss must be the IdP, aud this service's resource.
 * 2. claims[] from the token must cover the route's @RequireClaim value
 *    via hasClaim() dot-boundary matching.
 * 3. sid must not be in the deny-cache — revoked sessions die within the
 *    broker event propagation delay, not the access-token TTL.
 *
 * Un-decorated routes (no @RequireClaim) only require a valid token —
 * use @RequireClaim on everything that should be authorization-checked.
 */
@Injectable()
export class IamGuard implements CanActivate {
  private readonly logger = new Logger(IamGuard.name);
  private readonly jwks: ReturnType<typeof createRemoteJWKSet>;

  constructor(
    private readonly denyCache: DenyCacheService,
    private readonly reflector: Reflector,
    options: IamGuardOptions,
  ) {
    this.jwks = createRemoteJWKSet(new URL(options.jwksUrl));
    this.issuer = options.issuer;
    this.audience = options.audience;
  }

  private readonly issuer: string;
  private readonly audience: string;

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<IamRequest>();
    const auth = request.headers.authorization;
    if (!auth?.startsWith('Bearer ')) {
      throw new UnauthorizedException('missing bearer token');
    }

    let payload: { sub: string; sid?: string; claims?: string[] };
    try {
      const verified = await jwtVerify(auth.slice('Bearer '.length), this.jwks, {
        issuer: this.issuer,
        audience: this.audience,
        clockTolerance: 5,
      });
      payload = verified.payload as typeof payload;
    } catch (err) {
      throw new UnauthorizedException(`invalid token: ${(err as Error).message}`);
    }

    // Deny-cache: revoked sid ⇒ dead token, instantly (docs/05).
    if (this.denyCache.isRevoked(payload.sid)) {
      throw new UnauthorizedException('session revoked');
    }

    const required = this.reflector.get<{ claim: string; title?: string } | undefined>(
      REQUIRE_CLAIM_META,
      context.getHandler(),
    );
    if (required && !hasClaim(payload.claims ?? [], required.claim)) {
      throw new ForbiddenException(`missing claim '${required.claim}'`);
    }

    request.iam = { sub: payload.sub, sid: payload.sid, claims: payload.claims ?? [] };
    return true;
  }
}

export interface IamGuardOptions {
  /** The IdP's issuer, e.g. https://sso.corp.local — token `iss` must match. */
  issuer: string;
  /** This service's resource indicator, e.g. https://sso.corp.local/rs/inventory. */
  audience: string;
  /** The IdP's JWKS endpoint, e.g. https://sso.corp.local/oidc/jwks. */
  jwksUrl: string;
}
