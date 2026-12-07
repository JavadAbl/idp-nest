/**
 * The ONLY app-specific IAM configuration — mirrors apps/hr-portal-next's
 * config.ts: connection facts live here, nothing else.
 *
 * Maps to seed data: OidcClient 'sales-portal' (redirect :4200/callback,
 * namespace sales) and the resource indicator `<issuer>/rs/sales`.
 */
export interface PortalConfig {
  port: number;
  /** Browser-facing issuer — authorization redirects, and the `iss` baked
   *  into every token. Must match the IdP's OIDC_ISSUER exactly. */
  issuer: string;
  /** Base URL for SERVER-to-SERVER calls (token endpoint, JWKS). Defaults
   *  to `issuer`. In docker (compose.dev.yml `sales-portal`) the browser still
   *  sees http://localhost:3000, but inside the container the host-run IdP
   *  is reachable only via http://host.docker.internal:3000 — set
   *  IDP_INTERNAL_ISSUER to that. Token `iss`/`aud` verification always
   *  uses the public `issuer`/`resource`, never this. */
  internalIssuer: string;
  resource: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  /** Where the IdP returns the browser after RP-initiated logout. Must be in
   *  the client's registered post_logout_redirect_uris (prisma seed). */
  postLogoutRedirectUri: string;
}

export function loadConfig(): PortalConfig {
  const issuer = process.env.IDP_ISSUER ?? 'http://localhost:3000';
  const redirectUri = process.env.OIDC_REDIRECT_URI ?? 'http://localhost:4200/api/auth/callback';
  return {
    port: Number(process.env.PORT ?? 4200),
    issuer,
    internalIssuer: process.env.IDP_INTERNAL_ISSUER ?? issuer,
    resource: process.env.IDP_RESOURCE ?? 'http://localhost:3000/rs/sales',
    clientId: process.env.OIDC_CLIENT_ID ?? 'sales-portal',
    clientSecret: process.env.OIDC_CLIENT_SECRET ?? 'sales-secret',
    redirectUri,
    // Default to this app's own origin — the same correction the callback
    // makes for its redirect target.
    postLogoutRedirectUri: process.env.OIDC_POST_LOGOUT_REDIRECT_URI ?? new URL('/', new URL(redirectUri).origin).toString(),
  };
}
