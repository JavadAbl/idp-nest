import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Patch,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { AdminGuard, ADMIN_CLAIMS } from '#common/guards/admin.guard.js';
import { RequireAdminClaim } from '#common/guards/require-admin-claim.decorator.js';
import { NamespaceService } from '#modules/claims/services/namespace.service.js';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';

/**
 * Namespace membership administration (docs/06): the admin surface for
 * assigning users to clients' namespaces.
 *
 *   GET   /Users/:userId/namespaces          → current memberships
 *   PATCH /Users/:userId/namespaces          → REPLACE with an exact list
 *
 * Membership gates login (client-scoped) and claim grants (namespace-
 * scoped), so this is the primary access-control knob for users.
 */
@ApiTags('Users')
@UseGuards(AdminGuard)
@RequireAdminClaim(ADMIN_CLAIMS.users)
@Controller('Users/:userId/namespaces')
export class UserNamespaceController {
  constructor(
    private readonly prisma: PrismaProvider,
    private readonly namespaces: NamespaceService,
  ) {}

  @Get()
  @ApiOperation({ summary: "A user's namespace memberships (admin)" })
  async list(@Param('userId') userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
    if (!user) throw new NotFoundException(`user '${userId}' not found`);
    const held = await this.namespaces.namespacesOf(userId);
    // Assigned-by/since per row: the UI shows provenance like grants do.
    const rows = await this.prisma.userNamespace.findMany({
      where: { userId },
      orderBy: { createdAt: 'asc' },
      select: {
        service: true,
        assignedBy: true,
        createdAt: true,
        status: true,
        statusUpdatedBy: true,
        statusUpdatedAt: true,
      },
    });
    return {
      userId,
      namespaces: [...held],
      rows: rows.map((r) => ({
        service: r.service,
        assignedBy: r.assignedBy,
        assignedAt: r.createdAt,
        status: r.status,
        statusUpdatedBy: r.statusUpdatedBy,
        statusUpdatedAt: r.statusUpdatedAt,
      })),
    };
  }

  @Patch()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'REPLACE a user\u2019s memberships with an exact list (admin)' })
  async set(
    @Param('userId') userId: string,
    @Body() body: { namespaces?: unknown; statuses?: unknown },
  ): Promise<{ userId: string; added: string[]; removed: string[]; kept: string[]; namespaces: string[] }> {
    if (!body || !Array.isArray(body.namespaces)) {
      throw new BadRequestException('body must be { namespaces: string[] }');
    }
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
    if (!user) throw new NotFoundException(`user '${userId}' not found`);

    const statuses = normalizeStatuses(body.statuses);
    const change = await this.namespaces.setNamespaces(userId, body.namespaces as string[], 'admin');

    // Optional per-namespace status updates applied to the resulting
    // memberships (kept or freshly added). Anything not listed keeps its
    // current/default active status.
    if (statuses) {
      const wanted = [...new Set((body.namespaces as string[]).map((s) => String(s).trim()).filter(Boolean))];
      for (const [service, status] of Object.entries(statuses)) {
        if (!wanted.includes(service)) {
          throw new BadRequestException(`statuses references namespace '${service}' not in namespaces`);
        }
        await this.namespaces.setNamespaceStatus(userId, service, status, 'admin');
      }
    }
    return { userId, ...change, namespaces: body.namespaces as string[] };
  }

  @Patch(':service/status')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Set a user\u2019s status inside one namespace (admin)' })
  async setOne(
    @Param('userId') userId: string,
    @Param('service') service: string,
    @Body() body: { status?: unknown },
    @Req() req: AdminRequest,
  ): Promise<{ userId: string; service: string; status: 'active' | 'disabled' }> {
    const status = normalizeStatus(body.status);
    const membership = await this.namespaces.membershipStatus(userId, service);
    if (!membership) {
      throw new NotFoundException(`user '${userId}' does not hold the '${service}' namespace`);
    }
    const actor = req.admin?.sub ?? 'bootstrap-admin';
    await this.namespaces.setNamespaceStatus(userId, service, status, actor);
    return { userId, service, status };
  }
}

type AdminRequest = Request & { admin?: { sub: string } };

function normalizeStatus(value: unknown): 'active' | 'disabled' {
  if (value !== 'active' && value !== 'disabled') {
    throw new BadRequestException("status must be 'active' or 'disabled'");
  }
  return value;
}

function normalizeStatuses(value: unknown): Record<string, 'active' | 'disabled'> | null {
  if (value === undefined) return null;
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new BadRequestException('statuses must be an object mapping namespace to active|disabled');
  }
  const out: Record<string, 'active' | 'disabled'> = {};
  for (const [service, status] of Object.entries(value as Record<string, unknown>)) {
    out[service] = normalizeStatus(status);
  }
  return out;
}
