import { Body, Controller, Inject, Post, UnauthorizedException, BadRequestException } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Provider } from 'oidc-provider';
import { OIDC_PROVIDER } from '#common/libs/oidc/oidc.module.js';
import { OidcConfigs } from '#common/config/configs/oidc.config.js';
import { Configs } from '#common/config/config.type.js';
import { ConfigService } from '@nestjs/config';

/**
 * OIDC login for the admin console (docs/10 Phase 2 closure).
 *
 * The console is a confidential client: the SPA runs the authorization-code
 * + PKCE flow itself, but the CLIENT SECRET never reaches the browser — the
 * SPA sends { code, codeVerifier } here, and THIS server (same process as
 * the provider) performs the token exchange with the secret and returns
 * only the access token the admin API guards on.
 *
 * The SPA authorizes with resource=<issuer>/rs/idp so extraTokenClaims puts
 * the user's idp.admin.* grants into claims[] — the same token shape the
 * dev-admin-token bootstrap mints.
 */
@ApiTags('Auth')
@Controller('auth')
export class OidcExchangeController {
  constructor(
    @Inject(OIDC_PROVIDER) private readonly provider: Provider,
    private readonly configService: ConfigService<Configs>,
  ) {}

  @Post('exchange')
  @ApiOperation({ summary: 'Admin console OIDC callback: code + PKCE verifier → access token' })
  async exchange(
    @Body() body: { code: string; codeVerifier: string; redirectUri: string; resource?: string },
  ): Promise<{ accessToken: string }> {
    if (!body?.code || !body?.codeVerifier || !body?.redirectUri) {
      throw new BadRequestException('body must be { code, codeVerifier, redirectUri }');
    }
    const oidc = this.configService.getOrThrow<OidcConfigs>('oidc');
    const adminClientId = process.env.ADMIN_CONSOLE_CLIENT_ID ?? 'admin-console';
    const adminClientSecret = process.env.ADMIN_CONSOLE_CLIENT_SECRET ?? 'admin-console-secret';

    // Server-to-server token exchange against our own provider endpoint —
    // same validation the SDK performs in services (client auth, PKCE,
    // redirect_uri binding), keeping the secret out of the browser.
    const res = await fetch(`${oidc.issuer}/oidc/token`, {
      method: 'POST',
      headers: {
        authorization: `Basic ${Buffer.from(`${adminClientId}:${adminClientSecret}`).toString('base64')}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: body.code,
        redirect_uri: body.redirectUri,
        code_verifier: body.codeVerifier,
        // re-stated per RFC 8707: the token endpoint re-checks the resource
        // and issues the JWT-format token for it (opaque without this).
        ...(body.resource ? { resource: body.resource } : {}),
      }),
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new UnauthorizedException(`token exchange failed: ${detail.slice(0, 200)}`);
    }

    const token = (await res.json()) as { access_token?: string };
    if (!token.access_token) throw new UnauthorizedException('token exchange returned no access token');
    return { accessToken: token.access_token };
  }
}
