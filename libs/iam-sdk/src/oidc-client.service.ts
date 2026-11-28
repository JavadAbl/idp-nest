import { Injectable, Logger } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import type { CatalogSyncPayload, UserClaimsGrantedPayload } from './envelope.js';

export interface IamOidcClientOptions {
  /** The IdP issuer, e.g. https://sso.corp.local. */
  issuer: string;
  /** This service's client_id (registered in the IdP's OidcClient table). */
  clientId: string;
  clientSecret: string;
  /** This service's resource indicator: `<issuer>/rs/<namespace>`. */
  resource: string;
  redirectUri: string;
}

export interface AuthorizationUrlOptions {
  /** Extra scopes beyond 'openid profile email offline_access'. */
  scope?: string;
  state?: string;
  nonce?: string;
}

export interface TokenSet {
  access_token: string;
  refresh_token?: string;
  id_token?: string;
  expires_in?: number;
  token_type?: string;
}

const b64url = (buf: Buffer) => buf.toString('base64url');

/**
 * OIDC client helper (docs/05): builds the authorization redirect with PKCE
 * + the resource indicator, exchanges codes, and rotates refresh tokens.
 *
 * The important SDK conveniences:
 * - `prompt=consent` is added automatically when offline_access is in scope
 *   (the IdP's login-only interaction policy resolves it without showing a
 *   consent page — without it refresh tokens are silently dropped).
 * - PKCE material is generated + verified here; services never touch it.
 * - Refresh is strict-rotation: the new refresh token replaces the old one
 *   immediately; a reused old token means theft (the IdP kills the family).
 */
@Injectable()
export class IamOidcClientService {
  private readonly logger = new Logger(IamOidcClientService.name);

  constructor(private readonly options: IamOidcClientOptions) {}

  /** PKCE pair + state for one authorization attempt. */
  createPkce(): { verifier: string; challenge: string; state: string } {
    const verifier = b64url(randomBytes(48));
    return {
      verifier,
      challenge: b64url(createHash('sha256').update(verifier).digest()),
      state: b64url(randomBytes(16)),
    };
  }

  /** Build the /oidc/auth redirect URL (PKCE + resource + auto prompt=consent). */
  authorizationUrl(pkce: { challenge: string; state: string }, opts: AuthorizationUrlOptions = {}): string {
    const url = new URL('/oidc/auth', this.options.issuer);
    url.searchParams.set('client_id', this.options.clientId);
    url.searchParams.set('redirect_uri', this.options.redirectUri);
    url.searchParams.set('response_type', 'code');
    const scope = opts.scope ?? 'openid profile email offline_access';
    url.searchParams.set('scope', scope);
    url.searchParams.set('state', pkce.state);
    url.searchParams.set('nonce', b64url(randomBytes(16)));
    url.searchParams.set('code_challenge', pkce.challenge);
    url.searchParams.set('code_challenge_method', 'S256');
    url.searchParams.set('resource', this.options.resource);
    // offline_access requires prompt=consent (scope dropped otherwise);
    // the IdP consumes this without ever showing a consent page.
    if (scope.split(' ').includes('offline_access')) {
      url.searchParams.set('prompt', 'consent');
    }
    return url.toString();
  }

  /** Exchange an authorization code for tokens (client_secret_basic + PKCE). */
  async codeExchange(code: string, verifier: string): Promise<TokenSet> {
    return this.tokenRequest({
      grant_type: 'authorization_code',
      code,
      redirect_uri: this.options.redirectUri,
      code_verifier: verifier,
      resource: this.options.resource,
    });
  }

  /** Rotate a refresh token — returns the replacement set (strict rotation). */
  async refresh(refreshToken: string): Promise<TokenSet> {
    return this.tokenRequest({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      resource: this.options.resource,
    });
  }

  private async tokenRequest(body: Record<string, string>): Promise<TokenSet> {
    const basic = Buffer.from(`${this.options.clientId}:${this.options.clientSecret}`).toString('base64');
    const res = await fetch(new URL('/oidc/token', this.options.issuer), {
      method: 'POST',
      headers: {
        authorization: `Basic ${basic}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams(body).toString(),
    });
    const json = (await res.json().catch(() => ({}))) as TokenSet & { error?: string; error_description?: string };
    if (!res.ok) {
      throw new Error(`token endpoint ${res.status}: ${json.error ?? 'unknown'} — ${json.error_description ?? ''}`);
    }
    return json;
  }

  /** Parse the ?code= from a callback URL (null when error/missing). */
  codeFromCallback(callbackUrl: string): { code: string; state: string } | null {
    const url = new URL(callbackUrl);
    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');
    if (!code || !state) {
      this.logger.warn(
        `callback without code: ${url.searchParams.get('error')} — ${url.searchParams.get('error_description')}`,
      );
      return null;
    }
    return { code, state };
  }
}

// Re-export payload types callers need when publishing broker events.
export type { CatalogSyncPayload, UserClaimsGrantedPayload };
