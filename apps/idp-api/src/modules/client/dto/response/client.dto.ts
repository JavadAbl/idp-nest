import { Expose, Exclude } from 'class-transformer';

/**
 * Client view for GET /api/Clients. The secret is NEVER included —
 * it exists only in the 201 of create / 200 of rotate-secret responses.
 */
export class ClientDto {
  @Exclude()
  clientSecret: void; // compile-time marker: secrets must not leak into DTOs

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
  serviceNamespace: string;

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
}
