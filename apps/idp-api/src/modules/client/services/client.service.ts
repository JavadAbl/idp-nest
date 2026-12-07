import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { ClientRepository } from '../repositories/client.repository.js';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';

/**
 * OIDC client administration (docs/06): the IdP admin decides which
 * services may authenticate. Secrets are generated server-side (32 bytes,
 * base64url) and returned exactly once — same UX as GitHub PATs. The
 * stored value is the plain secret (oidc-provider compares plaintext on
 * client_secret_basic), so GET endpoints must never expose the column.
 */
@Injectable()
export class ClientsService {
  constructor(
    private readonly clientRep: ClientRepository,
    private readonly prisma: PrismaProvider,
  ) {}

  async clientGetMany() {
    // scope joined for the console's scope picker (name next to the FK)
    return this.prisma.oidcClient.findMany({
      orderBy: { createdAt: 'asc' },
      include: { scope: { select: { name: true } } },
    });
  }

  /** A scope binding must reference an existing scope row (BadRequest, not
   *  500, when the console sends a stale/typo'd id). */
  private async assertScopeExists(scopeId: string | null | undefined): Promise<void> {
    if (scopeId === undefined || scopeId === null) return;
    const scope = await this.prisma.scope.findUnique({ where: { id: scopeId }, select: { id: true } });
    if (!scope) throw new BadRequestException(`scope ${scopeId} not found`);
  }

  async clientCreate(payload: {
    clientId: string;
    clientName: string;
    serviceNamespace: string;
    redirectUris: string[];
    postLogoutRedirectUris?: string[];
    scopeId?: string | null;
  }) {
    await this.assertScopeExists(payload.scopeId);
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
        scopeId: payload.scopeId ?? null,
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
    payload: {
      clientName?: string;
      redirectUris?: string[];
      postLogoutRedirectUris?: string[];
      scopeId?: string | null;
    },
  ) {
    await this.assertScopeExists(payload.scopeId);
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
        // scopeId may be explicitly null (unbind) — spread only when the key exists
        ...(payload.scopeId !== undefined && { scopeId: payload.scopeId }),
      },
    });
  }

  private generateSecret(): string {
    return randomBytes(32).toString('base64url');
  }
}
