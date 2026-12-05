/**
 * The ONLY service-specific IAM configuration (docs/09 Phase 3 exit
 * criteria: "login + enforced claims with config only").
 *
 * Every value maps to a row the IdP admin created:
 *   - clientId/clientSecret → OidcClient 'demo-service'
 *   - resource              → resource indicator `<issuer>/rs/inventory`
 *                             (the SDK derives the claims namespace from it;
 *                              this service never names its own namespace)
 *   - serviceKey            → OidcClient.brokerKey (admin-issued)
 *   - idpBrokerKey          → the IdP's public broker key (broker config)
 */
export interface DemoConfig {
  port: number;
  issuer: string;
  resource: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  serviceKey: string;
  idpBrokerKey: string;
  brokerUrl?: string;
  /** Shared deny-list Redis URL (opt-in hard revocation guarantee). */
  sharedDenyListRedisUrl?: string;
}

export function loadConfig(overrides: Partial<DemoConfig> = {}): DemoConfig {
  return {
    port: Number(process.env.PORT ?? 4000),
    issuer: process.env.IDP_ISSUER ?? 'http://localhost:3000',
    resource: process.env.IDP_RESOURCE ?? 'http://localhost:3000/rs/inventory',
    clientId: process.env.OIDC_CLIENT_ID ?? 'demo-service',
    clientSecret: process.env.OIDC_CLIENT_SECRET ?? 'demo-secret',
    redirectUri: process.env.OIDC_REDIRECT_URI ?? 'http://localhost:4000/callback',
    serviceKey: process.env.BROKER_KEY ?? 'inventory-broker-key-123',
    idpBrokerKey: process.env.IDP_BROKER_KEY ?? 'dev-idp-broker-key-0123456789abcdef',
    brokerUrl: process.env.BROKER_URL, // absent → memory driver (dev)
    // Opt-in shared deny-list (docs/05 hard guarantee); absent → local cache only.
    sharedDenyListRedisUrl: process.env.SHARED_DENYLIST_REDIS_URL,
    ...overrides,
  };
}
