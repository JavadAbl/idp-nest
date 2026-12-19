import { Expose, Exclude } from 'class-transformer';
import { ApiHideProperty } from '@nestjs/swagger';

/**
 * Client view for GET /api/Clients. The secret is NEVER included —
 * it exists only in the 201 of create / 200 of rotate-secret responses.
 */
export class ClientDto {
  // Compile-time marker: secrets must not leak into DTOs. Hidden from the
  // OpenAPI schema — `void` is not a schema-able type, and Swagger treats it
  // as a circular reference (which broke GET /api-json).
  @ApiHideProperty()
  @Exclude()
  clientSecret: void;

  @Expose()
  id: string;

  @Expose()
  clientId: string;

  @Expose()
  clientName: string;

  @Expose()
  redirectUris: string[];

  @Expose()
  postLogoutRedirectUris: string[];

  @Expose()
  backchannelLogoutUris: string[];

  @Expose()
  serviceNamespace: string;

  /** Console-granted trust (docs/06): a trusted client may set its related
   *  users' claims directly through the /svc API (own namespace only). */
  @Expose()
  trusted: boolean;

  /** Assigned claim scopes (docs/06, M:N): each one the client REQUESTS
   *  widens its token claims by that scope's services. */
  @Expose()
  scopeIds: string[];

  @Expose()
  scopeNames: string[];

  @Expose()
  createdAt: Date;
}

/** Create / rotate response: the ONE place a secret is ever returned. */
export class ClientSecretDto {
  @Expose()
  id: string;

  @Expose()
  clientId: string;

  @Expose()
  clientSecret: string;

  /** Present on CREATE only: the generated per-client HMAC key for signing
   *  broker events. Rotating it is a separate endpoint because it has a
   *  different lifecycle than the OIDC client secret. */
  @Expose()
  brokerKey?: string;
}

/** Rotate-broker-key response: new brokerKey shown exactly once. */
export class ClientBrokerKeyDto {
  @Expose()
  id: string;

  @Expose()
  clientId: string;

  @Expose()
  brokerKey: string;
}
