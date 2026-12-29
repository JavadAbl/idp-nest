import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { ClientRepository } from '../repositories/client.repository.js';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';
import { GetManyQueryType } from '#common/dto/request/get-many-query.js';
import { buildFindManyArgs } from '#common/utils/prisma-util.js';

/**
 * OIDC client administration (docs/06): the IdP admin decides which
 * services may authenticate. Secrets are generated server-side (32 bytes,
 * base64url) and returned exactly once — same UX as GitHub PATs. The
 * stored value is the plain secret (oidc-provider compares plaintext on
 * client_secret_basic), so GET endpoints must never expose the column.
 *
 * Scope assignments are M:N (ClientScope — docs/06): a client holds zero
 * or many claim scopes; each one it REQUESTS widens its token's allowed
 * namespaces by that scope's services (union across the requested set).
 */
@Injectable()
export class ClientsService {
  constructor(
    private readonly clientRep: ClientRepository,
    private readonly prisma: PrismaProvider,
  ) {}

  async clientGetMany(query: GetManyQueryType<'OidcClient'>) {
    // scopes joined for the console's scope picker (names next to the rows)
    const args = buildFindManyArgs<'OidcClient'>(query, {
      searchableFields: ['clientId', 'clientName', 'serviceNamespace'],
      sortableFields: ['id', 'clientId', 'clientName', 'serviceNamespace', 'trusted', 'createdAt'],
      defaultSortBy: 'createdAt',
      defaultSortOrder: 'asc',
    });
    const [items, totalCount] = await Promise.all([
      this.prisma.oidcClient.findMany({ ...args,
      include: { scopes: { select: { scope: { select: { id: true, name: true } } }, orderBy: { createdAt: 'asc' } } },
      }),
      this.prisma.oidcClient.count({ where: args.where }),
    ]);
    return { items, totalCount };
  }

  /** Every scope id must reference an existing scope row (BadRequest, not
   *  500, when the console sends a stale/typo'd id). */
  private async assertScopesExist(scopeIds: string[] | undefined): Promise<void> {
    if (!scopeIds || scopeIds.length === 0) return;
    const found = await this.prisma.scope.findMany({ where: { id: { in: scopeIds } }, select: { id: true } });
    if (found.length !== new Set(scopeIds).size) {
      const known = new Set(found.map((s) => s.id));
      const missing = [...new Set(scopeIds)].filter((id) => !known.has(id));
      throw new BadRequestException(`scope(s) not found: ${missing.join(', ')}`);
    }
  }

  async clientCreate(payload: {
    clientId: string;
    clientName: string;
    serviceNamespace: string;
    redirectUris: string[];
    postLogoutRedirectUris?: string[];
    backchannelLogoutUris?: string[];
    scopeIds?: string[];
  }) {
    await this.assertScopesExist(payload.scopeIds);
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
        // Generated at registration so the broker integration works without
        // a manual DB edit; returned exactly once (ClientSecretDto.brokerKey).
        brokerKey: this.generateSecret(),
        redirectUris: JSON.stringify(payload.redirectUris),
        postLogoutRedirectUris: JSON.stringify(payload.postLogoutRedirectUris ?? []),
        backchannelLogoutUris: JSON.stringify(payload.backchannelLogoutUris ?? []),
        serviceNamespace: payload.serviceNamespace,
        ...(payload.scopeIds && {
          scopes: { create: [...new Set(payload.scopeIds)].map((scopeId) => ({ scopeId })) },
        }),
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

  /** Rotate the per-client broker HMAC key; new key shown exactly once. */
  async clientRotateBrokerKey(id: string) {
    const client = await this.clientRep.findUnique({ where: { id } });
    if (!client) throw new NotFoundException(`client ${id} not found`);
    return this.clientRep.update({
      where: { id },
      data: { brokerKey: this.generateSecret() },
    });
  }

  async clientUpdate(
    id: string,
    payload: {
      clientName?: string;
      redirectUris?: string[];
      postLogoutRedirectUris?: string[];
      backchannelLogoutUris?: string[];
      scopeIds?: string[];
      trusted?: boolean;
    },
  ) {
    await this.assertScopesExist(payload.scopeIds);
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
        ...(payload.backchannelLogoutUris && {
          backchannelLogoutUris: JSON.stringify(payload.backchannelLogoutUris),
        }),
        // scopeIds, when present, REPLACES the whole assignment set ([] clears
        // all — absent leaves unchanged)
        ...(payload.scopeIds && {
          scopes: {
            deleteMany: {},
            create: [...new Set(payload.scopeIds)].map((scopeId) => ({ scopeId })),
          },
        }),
        // trusted, when present, flips the /svc write gate. Null-coalesce so
        // `trusted: false` is not treated as absent — un-trusting must work.
        ...(payload.trusted !== undefined && { trusted: payload.trusted }),
      },
    });
  }

  private generateSecret(): string {
    return randomBytes(32).toString('base64url');
  }
}
