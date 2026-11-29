import { Body, Controller, Post, HttpCode, HttpStatus, Logger, BadRequestException } from '@nestjs/common';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { DenyCacheService } from './deny-cache.service.js';
import { IAM_GUARD_OPTIONS } from './iam.guard.js';
import { Inject } from '@nestjs/common';
import type { IamGuardOptions } from './iam.guard.js';
import { Public } from './public.decorator.js';

/**
 * Back-channel logout receiver (docs/05, docs/09 Phase 4) — registered by
 * IamSdkModule.forRoot on every SDK-wired service. The IdP POSTs
 * `logout_token=<JWT>` when a session dies; we verify it against the SAME
 * JWKS as access tokens, check the backchannel-logout event, then prime the
 * deny-cache with the sid. Result: a revoked session's still-valid JWTs die
 * on this service within the IdP's push — no broker required.
 *
 * Per OIDC Back-Channel Logout 1.0: the token MUST NOT contain a nonce, and
 * MUST carry the `events` member with the backchannel-logout URI.
 */
@Controller('backchannel-logout')
export class IamBackchannelController {
  private readonly logger = new Logger(IamBackchannelController.name);
  private readonly jwks: ReturnType<typeof createRemoteJWKSet>;
  private readonly issuer: string;

  constructor(
    private readonly denyCache: DenyCacheService,
    @Inject(IAM_GUARD_OPTIONS) options: IamGuardOptions,
  ) {
    this.jwks = createRemoteJWKSet(new URL(options.jwksUrl));
    this.issuer = options.issuer;
  }

  @Public()
  @Post()
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(
    @Body('logout_token') logoutToken?: string,
  ): Promise<void> {
    if (!logoutToken) throw new BadRequestException('missing logout_token');

    let payload: {
      iss?: string;
      aud?: string | string[];
      sid?: string;
      sub?: string;
      nonce?: string;
      events?: Record<string, unknown>;
    };
    try {
      ({ payload } = await jwtVerify(logoutToken, this.jwks, {
        issuer: this.issuer,
        clockTolerance: 5,
      }));
    } catch {
      throw new BadRequestException('invalid logout_token');
    }

    if (
      payload.nonce !== undefined || // spec: must NOT be present
      !payload.events?.['http://schemas.openid.net/event/backchannel-logout'] ||
      !payload.sid
    ) {
      throw new BadRequestException('malformed logout_token');
    }

    this.denyCache.onSessionRevoked({ sid: payload.sid, sub: payload.sub ?? 'unknown' });
    this.logger.log(`back-channel logout accepted for sid ${payload.sid}`);
  }
}
