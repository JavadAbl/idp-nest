/**
 * The ONLY app-specific IAM configuration — mirrors apps/inventory-demo's
 * app.config.ts: connection facts live here, nothing else.
 *
 * Maps to seed data: OidcClient 'hr-portal' (redirect :4100/callback,
 * namespace hr) and the resource indicator `<issuer>/rs/hr`.
 */
export interface PortalConfig {
  port: number;
  issuer: string;
  resource: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export function loadConfig(): PortalConfig {
  return {
    port: Number(process.env.PORT ?? 4100),
    issuer: process.env.IDP_ISSUER ?? 'http://localhost:3000',
    resource: process.env.IDP_RESOURCE ?? 'http://localhost:3000/rs/hr',
    clientId: process.env.OIDC_CLIENT_ID ?? 'hr-portal',
    clientSecret: process.env.OIDC_CLIENT_SECRET ?? 'hr-secret',
    redirectUri: process.env.OIDC_REDIRECT_URI ?? 'http://localhost:4100/api/auth/callback',
  };
}
