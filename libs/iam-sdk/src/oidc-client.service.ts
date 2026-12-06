import { Injectable, Logger } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import type { CatalogSyncPayload } from './envelope.js';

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

  /**
   * Single-flight rotations, keyed by the token being rotated.
   *
   * Strict rotation means a refresh token is single-use: rotating it twice is
   * indistinguishable from theft, and the IdP answers a replay by revoking the
   * whole family (the user is signed out everywhere). Two tabs, a retried
   * request or any other double-fire would therefore log the user out — so
   * concurrent callers for the SAME token share one in-flight request instead
   * of racing.
   *
   * Scope is this process. Two replicas of a service holding the same token
   * can still race; each service's own session store must hand a given refresh
   * token to one process at a time.
   */
  private readonly inflightRefreshes = new Map<string, Promise<TokenSet>>();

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

  /**
   * Rotate a refresh token — returns the replacement set (strict rotation).
   *
   * Coalesced: callers passing the same (one-shot) token while a rotation is
   * in flight all receive that rotation's result. The first caller's in-flight
   * promise is shared, so the token is sent to the IdP exactly once.
   */
  async refresh(refreshToken: string): Promise<TokenSet> {
    const existing = this.inflightRefreshes.get(refreshToken);
    if (existing) return existing;

    const pending = this.tokenRequest({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      resource: this.options.resource,
    });

    this.inflightRefreshes.set(refreshToken, pending);
    // Clear on settle only if still ours (a newer rotation of the same value
    // cannot normally happen — the token is one-shot — but never evict blindly).
    void pending
      .finally(() => {
        if (this.inflightRefreshes.get(refreshToken) === pending) {
          this.inflightRefreshes.delete(refreshToken);
        }
      })
      .catch(() => undefined);

    return pending;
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
export type { CatalogSyncPayload };
