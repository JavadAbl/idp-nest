import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { hasClaim, qualifyClaim } from './claims.js';
import { REQUIRE_CLAIM_META } from './require-claim.decorator.js';
import { PUBLIC_ROUTE_META } from './public.decorator.js';
import { DenyCacheService } from './deny-cache.service.js';
import { SHARED_DENY_LIST, SharedDenyListClient } from './shared-deny-list.client.js';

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
 *    broker event propagation delay, not the access-token TTL. Services
 *    that opted into the shared Redis deny-list (high-security routes,
 *    docs/05) add ONE extra GET: the revocation is then visible the
 *    instant the IdP writes it, with zero propagation lag.
 *
 * Un-decorated routes (no @RequireClaim) only require a valid token —
 * use @RequireClaim on everything that should be authorization-checked.
 */
/** DI token for the guard's connection settings (bound by IamSdkModule.forRoot). */
export const IAM_GUARD_OPTIONS = Symbol('IAM_GUARD_OPTIONS');

@Injectable()
export class IamGuard implements CanActivate {
  private readonly logger = new Logger(IamGuard.name);
  private readonly jwks: ReturnType<typeof createRemoteJWKSet>;

  constructor(
    private readonly denyCache: DenyCacheService,
    /** Optional hard-guarantee layer — null provider when not configured. */
    @Inject(SHARED_DENY_LIST) sharedDenyList: SharedDenyListClient | null,
    private readonly reflector: Reflector,
    // @Inject keeps this DI-friendly: @UseGuards(IamGuard) resolves the class
    // through Nest's injector, which reads design:paramtypes — a plain
    // options object would surface as an unresolvable `Object` parameter.
    @Inject(IAM_GUARD_OPTIONS) options: IamGuardOptions,
  ) {
    this.jwks = createRemoteJWKSet(new URL(options.jwksUrl));
    this.issuer = options.issuer;
    this.audience = options.audience;
    this.options = options;
    this.sharedDenyList = sharedDenyList;
  }

  private readonly sharedDenyList: SharedDenyListClient | null;
  private readonly options: IamGuardOptions;

  private readonly issuer: string;
  private readonly audience: string;

  async canActivate(context: ExecutionContext): Promise<boolean> {
    // @Public() opts a route out of a GLOBAL guard (login redirect, OIDC
    // callback, health). Explicit @UseGuards(IamGuard) still enforces —
    // @Public only makes sense in the global-guard setup.
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_ROUTE_META, [context.getHandler(), context.getClass()])) {
      return true;
    }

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

    // Opt-in hard guarantee (docs/05): one shared-Redis GET — revocations
    // are visible cross-replica the moment the IdP writes them. Fail-open
    // inside the client on Redis errors (local cache still applies).
    if (this.sharedDenyList && (await this.sharedDenyList.isSidDenied(payload.sid))) {
      throw new UnauthorizedException('session revoked (shared deny-list)');
    }

    const required = this.reflector.get<{ claim: string; title?: string } | undefined>(
      REQUIRE_CLAIM_META,
      context.getHandler(),
    );
    if (required) {
      // @RequireClaim holds the BARE `controller/action` form (the same thing
      // this service publishes). Tokens carry QUALIFIED claims
      // ('inventory.products.delete'), so the required claim is qualified
      // here with this service's own namespace before matching.
      const requiredKey = qualifyClaim(this.options.namespace, required.claim);
      if (!hasClaim(payload.claims ?? [], requiredKey)) {
        throw new ForbiddenException(`missing claim '${requiredKey}'`);
      }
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
  /**
   * This service's claims namespace, derived from `audience` (`/rs/<ns>`).
   * Used to qualify bare @RequireClaim values before matching. Never taken
   * from user input — the module derives it from the configured resource.
   */
  namespace: string;
}
