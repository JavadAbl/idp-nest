import { Injectable, NotFoundException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { ClientRepository } from '../repositories/client.repository.js';

/**
 * OIDC client administration (docs/06): the IdP admin decides which
 * services may authenticate. Secrets are generated server-side (32 bytes,
 * base64url) and returned exactly once — same UX as GitHub PATs. The
 * stored value is the plain secret (oidc-provider compares plaintext on
 * client_secret_basic), so GET endpoints must never expose the column.
 */
@Injectable()
export class ClientsService {
  constructor(private readonly clientRep: ClientRepository) {}

  async clientGetMany() {
    return this.clientRep.findMany({ orderBy: { createdAt: 'asc' } }).then(({ items }) => items);
  }

  async clientCreate(payload: {
    clientId: string;
    clientName: string;
    serviceNamespace: string;
    redirectUris: string[];
    postLogoutRedirectUris?: string[];
  }) {
    await this.clientRep.checkDuplicateBy({ where: { clientId: payload.clientId } }, 'clientId', payload.clientId);
    await this.clientRep.checkDuplicateBy(
      { where: { serviceNamespace: payload.serviceNamespace } },
      'serviceNamespace',
      payload.serviceNamespace,
    );

    return this.clientRep.create({
      data: {
        clientId: payload.clientId,
        clientName: payload.clientName,
        clientSecret: this.generateSecret(),
        redirectUris: JSON.stringify(payload.redirectUris),
        postLogoutRedirectUris: JSON.stringify(payload.postLogoutRedirectUris ?? []),
        serviceNamespace: payload.serviceNamespace,
      },
    });
  }

  async clientRotateSecret(id: string) {
    const client = await this.clientRep.findUnique({ where: { id } });
    if (!client) throw new NotFoundException(`client ${id} not found`);
    return this.clientRep.update({
      where: { id },
      data: { clientSecret: this.generateSecret() },
    });
  }

  async clientUpdate(
    id: string,
    payload: { clientName?: string; redirectUris?: string[]; postLogoutRedirectUris?: string[] },
  ) {
    const client = await this.clientRep.findUnique({ where: { id } });
    if (!client) throw new NotFoundException(`client ${id} not found`);
    return this.clientRep.update({
      where: { id },
      data: {
        ...(payload.clientName && { clientName: payload.clientName }),
        ...(payload.redirectUris && { redirectUris: JSON.stringify(payload.redirectUris) }),
        ...(payload.postLogoutRedirectUris && {
          postLogoutRedirectUris: JSON.stringify(payload.postLogoutRedirectUris),
        }),
      },
    });
  }

  private generateSecret(): string {
    return randomBytes(32).toString('base64url');
  }
}
