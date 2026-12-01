/**
 * The ONLY app-specific IAM configuration — mirrors apps/inventory-demo's
 * app.config.ts: connection facts live here, nothing else.
 *
 * Maps to seed data: OidcClient 'hr-portal' (redirect :4100/callback,
 * namespace hr) and the resource indicator `<issuer>/rs/hr`.
 */
export interface PortalConfig {
  port: number;
  /** Browser-facing issuer — authorization redirects, and the `iss` baked
   *  into every token. Must match the IdP's OIDC_ISSUER exactly. */
  issuer: string;
  /** Base URL for SERVER-to-SERVER calls (token endpoint, JWKS). Defaults
   *  to `issuer`. In docker (compose.dev.yml `hr-portal`) the browser still
   *  sees http://localhost:3000, but inside the container the host-run IdP
   *  is reachable only via http://host.docker.internal:3000 — set
   *  IDP_INTERNAL_ISSUER to that. Token `iss`/`aud` verification always
   *  uses the public `issuer`/`resource`, never this. */
  internalIssuer: string;
  resource: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export function loadConfig(): PortalConfig {
  const issuer = process.env.IDP_ISSUER ?? 'http://localhost:3000';
  return {
    port: Number(process.env.PORT ?? 4100),
    issuer,
    internalIssuer: process.env.IDP_INTERNAL_ISSUER ?? issuer,
    resource: process.env.IDP_RESOURCE ?? 'http://localhost:3000/rs/hr',
    clientId: process.env.OIDC_CLIENT_ID ?? 'hr-portal',
    clientSecret: process.env.OIDC_CLIENT_SECRET ?? 'hr-secret',
    redirectUri: process.env.OIDC_REDIRECT_URI ?? 'http://localhost:4100/api/auth/callback',
  };
}
