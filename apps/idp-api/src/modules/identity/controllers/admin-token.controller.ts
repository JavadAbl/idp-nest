import { Body, Controller, Post, UnauthorizedException } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { SignJWT, importJWK } from 'jose';
import * as fs from 'node:fs';
import { timingSafeEqual } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { OidcConfigs } from '#common/config/configs/oidc.config.js';
import { Configs } from '#common/config/config.type.js';

/**
 * The IdP admin's ONLY login: credentials → idp.admin JWT.
 *
 * The admin is a bootstrapped identity that lives in .env only
 * (IDP_ADMIN_USERNAME / IDP_ADMIN_PASSWORD) — deliberately NOT a User row:
 * it is independent of both local and AD users, cannot be locked out,
 * deleted or modified through the admin API, and survives any DB wipe.
 * It carries the full idp.admin surface unconditionally (no grant rows).
 *
 * Available in every environment (this is the production path too — the
 * old dev-only gate made production dependent on OIDC logins by DB users,
 * which contradicts the env-only admin model).
 */
@ApiTags('Auth')
@Controller('auth')
export class AdminTokenController {
  constructor(private readonly configService: ConfigService<Configs>) {}

  /** Constant-time string compare (lengths are public — the digest isn't). */
  private same(a: string, b: string): boolean {
    const da = Buffer.from(a);
    const db = Buffer.from(b);
    if (da.length !== db.length) {
      // still burn a comparison so timing doesn't leak the length check
      timingSafeEqual(da, da);
      return false;
    }
    return timingSafeEqual(da, db);
  }

  @Post('admin-token')
  @ApiOperation({ summary: 'IdP admin (.env credentials) → idp.admin JWT' })
  async adminToken(@Body() body: { username: string; password: string }): Promise<{ token: string }> {
    const username = process.env.IDP_ADMIN_USERNAME ?? 'admin';
    const password = process.env.IDP_ADMIN_PASSWORD ?? 'admin';

    if (!body?.username || !body?.password || !this.same(body.username, username) || !this.same(body.password, password)) {
      throw new UnauthorizedException('invalid credentials');
    }

    const oidc = this.configService.getOrThrow<OidcConfigs>('oidc');
    const keyset = JSON.parse(fs.readFileSync(oidc.jwksPath, 'utf-8')) as {
      keys: Array<Record<string, unknown>>;
    };
    const signingJwk = keyset.keys.find((k) => k.d); // EC private key member
    if (!signingJwk) throw new Error('no private signing key in JWKS');
    const key = await importJWK(signingJwk as import('jose').JWK, 'ES256');

    // Fixed identity: the env admin has no DB row, so sub is a stable
    // symbolic id (never a userId) and claims are the full surface.
    const token = await new SignJWT({ claims: ['idp.admin'] })
      .setProtectedHeader({ alg: 'ES256', kid: signingJwk.kid as string | undefined })
      .setSubject('idp-admin')
      .setIssuer(oidc.issuer)
      .setAudience('idp-admin-api')
      .setIssuedAt()
      .setExpirationTime('30m')
      .sign(key);

    return { token };
  }
}
