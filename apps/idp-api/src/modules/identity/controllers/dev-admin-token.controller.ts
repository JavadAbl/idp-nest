import { Body, Controller, ForbiddenException, Post, UnauthorizedException } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { SignJWT, importJWK } from 'jose';
import * as fs from 'node:fs';
import { ConfigService } from '@nestjs/config';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';
import { verifyPassword } from '#common/utils/password.js';
import { OidcConfigs } from '#common/config/configs/oidc.config.js';
import { Configs } from '#common/config/config.type.js';
import { isProd } from '#common/config/configs/app.config.js';

/**
 * DEV-ONLY bootstrap: exchange the seeded admin's credentials for an
 * idp.admin JWT so the guarded admin API is usable before any real user
 * has gone through an OIDC flow (docs/09 Phase 2 interim).
 *
 * Hard-gated on NODE_ENV !== production. It deliberately does NOT depend on
 * IDENTITY_DEV_MODE: that flag means "no domain controller", and a developer
 * who wires a real DC still needs a way into the console (the alternative —
 * a full OIDC login through admin-console — needs the SPA running).
 * Production admins always obtain their token via the authorization-code
 * flow against the IdP (their user carries idp.admin.* grants).
 */
@ApiTags('Auth')
@Controller('auth')
export class DevAdminTokenController {
  constructor(
    private readonly prisma: PrismaProvider,
    private readonly configService: ConfigService<Configs>,
  ) {}

  @Post('dev-admin-token')
  @ApiOperation({ summary: 'DEV ONLY: credentials → idp.admin JWT (bootstrap)' })
  async devAdminToken(@Body() body: { username: string; password: string }): Promise<{ token: string }> {
    if (isProd()) {
      throw new ForbiddenException('dev-only endpoint (never available in production)');
    }

    const user = await this.prisma.user.findUnique({
      where: { username: body.username },
      include: { localCredential: true },
    });
    if (!user?.localCredential || user.status !== 'active') {
      throw new UnauthorizedException('invalid credentials');
    }
    const ok = await verifyPassword(user.localCredential.passwordHash, body.password).catch(() => false);
    if (!ok) throw new UnauthorizedException('invalid credentials');

    // Any local user may authenticate here, but the token carries exactly
    // the idp.admin.* grants the user actually has — the guard enforces
    // them. The seeded bootstrap admin has 'idp.admin' (full surface).
    const grants = await this.prisma.grant.findMany({ where: { userId: user.id }, select: { claimKey: true } });
    const adminClaims = grants.map((g) => g.claimKey).filter((k) => k === 'idp.admin' || k.startsWith('idp.admin.'));
    if (adminClaims.length === 0) {
      throw new ForbiddenException('user has no idp.admin.* grants');
    }

    const oidc = this.configService.getOrThrow<OidcConfigs>('oidc');
    const keyset = JSON.parse(fs.readFileSync(oidc.jwksPath, 'utf-8')) as {
      keys: Array<Record<string, unknown>>;
    };
    const signingJwk = keyset.keys.find((k) => k.d); // EC private key member
    if (!signingJwk) throw new Error('no private signing key in JWKS');
    const key = await importJWK(signingJwk as import('jose').JWK, 'ES256');

    const token = await new SignJWT({ claims: adminClaims })
      .setProtectedHeader({ alg: 'ES256', kid: signingJwk.kid as string | undefined })
      .setSubject(user.id)
      .setIssuer(oidc.issuer)
      .setAudience('idp-admin-api')
      .setIssuedAt()
      .setExpirationTime('30m')
      .sign(key);

    return { token };
  }
}
