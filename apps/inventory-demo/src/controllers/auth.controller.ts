import {
  Controller,
  Get,
  Post,
  Query,
  Redirect,
  HttpCode,
  HttpStatus,
  UnauthorizedException,
  Req,
} from '@nestjs/common';
import { IamOidcClientService, Public, type IamRequest, type TokenSet } from '@idp/iam-sdk';

/**
 * Login entry points — public routes (the global IamGuard skips them via
 * @Public; the OIDC dance has no bearer token yet). The service redirects
 * the browser to the IdP with PKCE + resource indicator; the SDK builds
 * all of it (auto prompt=consent for offline_access included).
 *
 * Token storage here is an in-memory Map keyed by `state` (demo only — a
 * real service persists PKCE verifier + tokens against its own session).
 */
@Controller('auth')
export class AuthController {
  /** state → { verifier, tokens } — demo-grade session store. */
  static readonly sessions = new Map<string, { verifier: string; tokens?: TokenSet }>();

  constructor(private readonly oidc: IamOidcClientService) {}

  @Public()
  @Get('login')
  @Redirect(undefined as unknown as string, 302)
  login() {
    const pkce = this.oidc.createPkce();
    AuthController.sessions.set(pkce.state, { verifier: pkce.verifier });
    return { url: this.oidc.authorizationUrl(pkce), statusCode: 302 };
  }

  @Public()
  @Get('callback')
  @HttpCode(HttpStatus.OK)
  async callback(@Query('code') code: string, @Query('state') state: string) {
    const entry = AuthController.sessions.get(state);
    if (!entry || !code) throw new UnauthorizedException('unknown state (login expired?)');
    const tokens = await this.oidc.codeExchange(code, entry.verifier);
    entry.tokens = tokens;
    return {
      state,
      access_token: tokens.access_token,
      refresh_token: tokens.refresh_token,
      expires_in: tokens.expires_in,
    };
  }

  @Public()
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  async refresh(@Query('state') state: string) {
    const entry = AuthController.sessions.get(state);
    if (!entry?.tokens?.refresh_token) throw new UnauthorizedException('no refresh token for state');
    // Strict rotation: the replacement set replaces the old one immediately.
    entry.tokens = await this.oidc.refresh(entry.tokens.refresh_token);
    return {
      state,
      access_token: entry.tokens.access_token,
      refresh_token: entry.tokens.refresh_token,
    };
  }

  @Get('me')
  me(@Req() req: IamRequest) {
    // Global IamGuard already verified the token and attached `iam`.
    if (!req.iam) throw new UnauthorizedException('not authenticated');
    return { sub: req.iam.sub, sid: req.iam.sid, claims: req.iam.claims };
  }
}
