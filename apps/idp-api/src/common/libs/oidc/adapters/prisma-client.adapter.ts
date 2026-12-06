import type { Adapter } from 'oidc-provider';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';

/**
 * Client adapter for oidc-provider: reads registered relying services from the
 * OidcClient table (docs/06). oidc-provider instantiates the configured adapter
 * class with the model name 'Client' and calls find(clientId).
 *
 * For all other model names the request is served by the Redis runtime store;
 * the Client model's write/revoke paths delegate there too (clients are
 * administered in the console, never through the protocol endpoints).
 */
export class PrismaClientAdapter implements Adapter {
  constructor(
    private readonly prisma: PrismaProvider,
    private readonly fallback: Adapter,
  ) {}

  async find(id: string): Promise<Record<string, unknown> | undefined> {
    const client = await this.prisma.oidcClient.findUnique({ where: { clientId: id } });
    if (!client) return undefined;
    return {
      client_id: client.clientId,
      client_secret: client.clientSecret,
      client_name: client.clientName,
      redirect_uris: JSON.parse(client.redirectUris) as string[],
      post_logout_redirect_uris: JSON.parse(client.postLogoutRedirectUris) as string[],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'client_secret_basic',
    };
  }

  async upsert(id: string, payload: Record<string, unknown>, expiresIn?: number): Promise<void> {
    return this.fallback.upsert(id, payload, expiresIn);
  }

  async findByUserCode(userCode: string): Promise<Record<string, unknown> | undefined> {
    return (await this.fallback.findByUserCode(userCode)) ?? undefined;
  }

  async findByUid(uid: string): Promise<Record<string, unknown> | undefined> {
    return (await this.fallback.findByUid(uid)) ?? undefined;
  }

  async consume(id: string): Promise<void> {
    return this.fallback.consume(id);
  }

  async destroy(id: string): Promise<void> {
    return this.fallback.destroy(id);
  }

  async revokeByGrantId(grantId: string): Promise<void> {
    return this.fallback.revokeByGrantId(grantId);
  }
}
