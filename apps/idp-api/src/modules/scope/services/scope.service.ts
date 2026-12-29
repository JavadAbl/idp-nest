import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';
import { parseClaimKey } from '#common/utils/claims.js';
import { GetManyQueryType } from '#common/dto/request/get-many-query.js';
import { buildFindManyArgs } from '#common/utils/prisma-util.js';

export interface ScopeDto {
  id: string;
  name: string;
  description: string | null;
  services: string[];
  clientIds: string[];
  createdAt: Date;
}

/**
 * Claim-scope administration (docs/06): a scope is a named bundle of service
 * namespaces a client may REQUEST to widen its token claims beyond its own
 * namespace. Assignments are M:N (ClientScope) — a client holds zero or many
 * scopes, and the namespaces of every REQUESTED assigned scope UNION with
 * the client's own namespace (claims.service.ts allowedNamespacesFor).
 * Unassigning (or editing a scope's services) applies to the NEXT token;
 * existing tokens die with their exp/sid.
 */
@Injectable()
export class ScopesService {
  private readonly logger = new Logger(ScopesService.name);

  constructor(private readonly prisma: PrismaProvider) {}

  async scopeGetMany(query: GetManyQueryType<'Scope'>): Promise<{ items: ScopeDto[]; totalCount: number }> {
    const args = buildFindManyArgs<'Scope'>(query, {
      searchableFields: ['name', 'description'],
      sortableFields: ['id', 'name', 'description', 'createdAt'],
      defaultSortBy: 'createdAt',
      defaultSortOrder: 'asc',
    });
    const [scopes, totalCount] = await Promise.all([
      this.prisma.scope.findMany({
        ...args,
      include: {
        services: { orderBy: { service: 'asc' } },
        clients: { select: { client: { select: { clientId: true } } }, orderBy: { createdAt: 'asc' } },
      },
      }),
      this.prisma.scope.count({ where: args.where }),
    ]);
    const items = scopes.map((s) => ({
      id: s.id,
      name: s.name,
      description: s.description,
      services: s.services.map((x) => x.service),
      clientIds: s.clients.map((c) => c.client.clientId),
      createdAt: s.createdAt,
    }));
    return { items, totalCount };
  }

  /**
   * Every known service namespace — clients' serviceNamespace ∪ the claim
   * catalog's services — for the console's scope pickers. A namespace may
   * exist in one, the other, or both; `clients`/`catalog` say where it came
   * from so the dropdown can hint it (e.g. a client registered but its
   * catalog still empty).
   */
  async scopeNamespaces(): Promise<Array<{ service: string; clients: string[]; inCatalog: boolean }>> {
    const [clients, catalog] = await Promise.all([
      this.prisma.oidcClient.findMany({ select: { serviceNamespace: true, clientId: true }, orderBy: { serviceNamespace: 'asc' } }),
      this.prisma.claimCatalogEntry.findMany({
        where: { status: 'approved' },
        select: { service: true },
        distinct: ['service'],
        orderBy: { service: 'asc' },
      }),
    ]);
    const byService = new Map<string, { service: string; clients: string[]; inCatalog: boolean }>();
    for (const c of clients) {
      const entry = byService.get(c.serviceNamespace) ?? { service: c.serviceNamespace, clients: [], inCatalog: false };
      entry.clients.push(c.clientId);
      byService.set(c.serviceNamespace, entry);
    }
    for (const { service } of catalog) {
      const entry = byService.get(service) ?? { service, clients: [], inCatalog: false };
      entry.inCatalog = true;
      byService.set(service, entry);
    }
    return [...byService.values()].sort((a, b) => a.service.localeCompare(b.service));
  }

  async scopeGetOne(id: string): Promise<ScopeDto> {
    const s = await this.prisma.scope.findUnique({
      where: { id },
      include: {
        services: { orderBy: { service: 'asc' } },
        clients: { select: { client: { select: { clientId: true } } }, orderBy: { createdAt: 'asc' } },
      },
    });
    if (!s) throw new NotFoundException(`scope ${id} not found`);
    return {
      id: s.id,
      name: s.name,
      description: s.description,
      services: s.services.map((x) => x.service),
      clientIds: s.clients.map((c) => c.client.clientId),
      createdAt: s.createdAt,
    };
  }

  async scopeCreate(payload: { name: string; description?: string; services: string[] }): Promise<ScopeDto> {
    this.assertValidServices(payload.services);
    const dupe = await this.prisma.scope.findUnique({ where: { name: payload.name } });
    if (dupe) throw new BadRequestException(`scope name '${payload.name}' already exists`);

    const scope = await this.prisma.scope.create({
      data: {
        name: payload.name,
        description: payload.description,
        services: { create: payload.services.map((service) => ({ service })) },
      },
      include: { services: { orderBy: { service: 'asc' } }, clients: { select: { client: { select: { clientId: true } } }, orderBy: { createdAt: 'asc' } } },
    });
    this.logger.log(`scope '${scope.name}' created (services: ${payload.services.join(', ')})`);
    return this.toDto(scope);
  }

  async scopeUpdate(
    id: string,
    payload: { name?: string; description?: string | null; services?: string[] },
  ): Promise<ScopeDto> {
    const existing = await this.prisma.scope.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException(`scope ${id} not found`);
    if (payload.name && payload.name !== existing.name) {
      const dupe = await this.prisma.scope.findUnique({ where: { name: payload.name } });
      if (dupe) throw new BadRequestException(`scope name '${payload.name}' already exists`);
    }
    if (payload.services) this.assertValidServices(payload.services);

    const scope = await this.prisma.scope.update({
      where: { id },
      data: {
        ...(payload.name && { name: payload.name }),
        ...(payload.description !== undefined && { description: payload.description }),
        ...(payload.services && {
          services: {
            deleteMany: {},
            create: payload.services.map((service) => ({ service })),
          },
        }),
      },
      include: { services: { orderBy: { service: 'asc' } }, clients: { select: { client: { select: { clientId: true } } }, orderBy: { createdAt: 'asc' } } },
    });
    this.logger.log(`scope '${scope.name}' updated`);
    return this.toDto(scope);
  }

  async scopeDelete(id: string): Promise<void> {
    const inUse = await this.prisma.clientScope.count({ where: { scopeId: id } });
    if (inUse > 0) {
      throw new BadRequestException(
        `scope is assigned to ${inUse} client(s) — unassign them first (deleting it would silently strip their widening)`,
      );
    }
    // ScopeService rows reference the scope (no cascade in the schema), so
    // delete the membership first — in one transaction so a half-deleted
    // scope can't linger.
    const deleted = await this.prisma.$transaction([
      this.prisma.scopeService.deleteMany({ where: { scopeId: id } }),
      this.prisma.scope.deleteMany({ where: { id } }),
    ]);
    if (deleted[1].count === 0) throw new NotFoundException(`scope ${id} not found`);
    this.logger.log(`scope ${id} deleted`);
  }

  /** Service namespaces must look like claim-key first segments (a bare
   * namespace, e.g. 'hr' — not 'hr.employees'). */
  private assertValidServices(services: string[]): void {
    if (services.length === 0) {
      throw new BadRequestException('scope needs at least one service namespace');
    }
    for (const s of services) {
      const parsed = parseClaimKey(s);
      if (!parsed || parsed.controller !== undefined || parsed.action !== undefined) {
        throw new BadRequestException(
          `'${s}' is not a bare service namespace (expected e.g. 'hr', not 'hr.employees')`,
        );
      }
    }
  }

  private toDto(s: {
    id: string;
    name: string;
    description: string | null;
    createdAt: Date;
    services: Array<{ service: string }>;
    clients: Array<{ client: { clientId: string } }>;
  }): ScopeDto {
    return {
      id: s.id,
      name: s.name,
      description: s.description,
      services: s.services.map((x) => x.service),
      clientIds: s.clients.map((c) => c.client.clientId),
      createdAt: s.createdAt,
    };
  }
}
