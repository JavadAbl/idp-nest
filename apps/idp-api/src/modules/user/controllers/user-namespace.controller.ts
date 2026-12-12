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
  UseGuards,
} from '@nestjs/common';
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
      select: { service: true, assignedBy: true, createdAt: true },
    });
    return {
      userId,
      namespaces: [...held],
      rows: rows.map((r) => ({ service: r.service, assignedBy: r.assignedBy, assignedAt: r.createdAt })),
    };
  }

  @Patch()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'REPLACE a user\u2019s memberships with an exact list (admin)' })
  async set(
    @Param('userId') userId: string,
    @Body() body: { namespaces?: unknown },
  ): Promise<{ userId: string; added: string[]; removed: string[]; kept: string[]; namespaces: string[] }> {
    if (!body || !Array.isArray(body.namespaces)) {
      throw new BadRequestException('body must be { namespaces: string[] }');
    }
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
    if (!user) throw new NotFoundException(`user '${userId}' not found`);

    const change = await this.namespaces.setNamespaces(userId, body.namespaces as string[], 'admin');
    return { userId, ...change, namespaces: body.namespaces as string[] };
  }
}
