import { OidcClient } from '#common/infrastructure/database/generated/prisma/client.js';
import { GetManyQueryType } from '#common/dto/request/get-many-query.js';

export abstract class ClientsServiceContract {
  /** List registered clients (secrets never leave the service). */
  abstract clientGetMany(query: GetManyQueryType<'OidcClient'>): Promise<{ items: OidcClient[]; totalCount: number }>;

  /** Register a client; the generated secret is returned ONCE to the caller. */
  abstract clientCreate(payload: {
    clientId: string;
    clientName: string;
    serviceNamespace: string;
    redirectUris: string[];
    postLogoutRedirectUris?: string[];
    backchannelLogoutUris?: string[];
  }): Promise<OidcClient>;

  /** Rotate the client secret; new secret returned ONCE. */
  abstract clientRotateSecret(id: string): Promise<OidcClient>;

  /** Rotate the per-client broker HMAC key; new key returned ONCE. */
  abstract clientRotateBrokerKey(id: string): Promise<OidcClient>;

  /** Update editable fields (name, redirect URIs, post-logout URIs, backchannel URIs). */
  abstract clientUpdate(
    id: string,
    payload: {
      clientName?: string;
      redirectUris?: string[];
      postLogoutRedirectUris?: string[];
      backchannelLogoutUris?: string[];
    },
  ): Promise<OidcClient>;
}
