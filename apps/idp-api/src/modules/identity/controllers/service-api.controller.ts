import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';
import { ClaimsServiceContract } from '#modules/claims/contracts/claims-service.contract.js';
import { NamespaceService } from '#modules/claims/services/namespace.service.js';
import { ServiceAuthGuard } from '#common/guards/service-auth.guard.js';

/**
 * The service-facing REST surface (docs/06). Clients (registered relying
 * services) already authenticate to the broker with an HMAC key; this is the
 * REST twin for read-model queries that do not fit a signed event:
 *
 *   GET  /svc/me/users                 → users related to me (members of my namespace)
 *   GET  /svc/me/catalog               → MY catalog claims (my namespace only)
 *   GET  /svc/me/users/:userId/claims  → a related user's claims (mine only)
 *   POST /svc/me/users/:userId/claims/sync → re-broadcast claims for one user
 *
 * Auth: HTTP Basic over TLS — `clientId:clientSecret`, the same pair the
 * token endpoint already accepts (client_secret_basic). The guard resolves
 * the OidcClient row and attaches it as `req.service`; every handler then
 * derives the namespace from THAT row (never from the URL), so a client
 * can only ever see its own slice — the broker's rule: the row is the
 * authority on the namespace.
 *
 * Routes sit under /svc (global 'api' prefix applies: /api/svc/…) and are
 * mounted in the identity module, next to the interaction controller.
 */
@ApiTags('svc')
@UseGuards(ServiceAuthGuard)
@Controller('svc/me')
export class ServiceApiController {
  constructor(
    private readonly prisma: PrismaProvider,
    private readonly namespaces: NamespaceService,
    private readonly claimsService: ClaimsServiceContract,
  ) {}

  // ── my related users ──────────────────────────────────────

  @Get('users')
  @ApiOperation({ summary: 'Users related to this client (members of its namespace), paged' })
  async myUsers(
    @Req() req: Request & { service?: { serviceNamespace: string } },
    @Query('page') pageRaw?: string,
    @Query('pageSize') pageSizeRaw?: string,
  ) {
    const page = Math.max(1, Number.parseInt(pageRaw ?? '1', 10) || 1);
    const pageSize = Math.min(100, Math.max(1, Number.parseInt(pageSizeRaw ?? '20', 10) || 20));
    const result = await this.namespaces.membersOf(req.service!.serviceNamespace, page, pageSize);
    return {
      totalCount: result.totalCount,
      page,
      pageSize,
      items: result.items.map((u) => ({
        id: u.id,
        username: u.username,
        email: u.email,
        displayName: u.displayName,
        source: u.source,
        status: u.status,
        memberSince: u.assignedAt,
      })),
    };
  }

  // ── my catalog claims ──────────────────────────────────────

  @Get('catalog')
  @ApiOperation({ summary: "This client's own catalog claims (its namespace only, approved)" })
  async myCatalog(@Req() req: Request & { service?: { serviceNamespace: string } }) {
    const ns = req.service!.serviceNamespace;
    const entries = await this.prisma.claimCatalogEntry.findMany({
      where: { service: ns, status: 'approved' },
      orderBy: [{ controller: 'asc' }, { action: 'asc' }],
      select: { key: true, controller: true, action: true, title: true, syncedAt: true },
    });
    return {
      namespace: ns,
      count: entries.length,
      entries: entries.map((e) => ({
        key: e.key,
        title: e.title,
        controller: e.controller,
        action: e.action,
        declaredAt: e.syncedAt,
      })),
    };
  }

  // ── my users' claims ───────────────────────────────────────

  @Get('users/:userId/claims')
  @ApiOperation({ summary: "A related user's claims — 401 if the user is not a member of my namespace" })
  async userClaims(
    @Req() req: Request & { service?: { serviceNamespace: string } },
    @Param('userId') userId: string,
  ) {
    // Membership check FIRST: a client must not learn anything (not even
    // claim counts) about users outside its namespace.
    const member = await this.namespaces.isMember(userId, req.service!.serviceNamespace);
    if (!member) {
      throw new UnauthorizedException('user is not related to this service');
    }
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { username: true, displayName: true, status: true },
    });
    const grants = await this.prisma.grant.findMany({
      where: { userId },
      select: { claimKey: true, grantedBy: true, reason: true, createdAt: true },
      orderBy: { claimKey: 'asc' },
    });
    return {
      userId,
      username: user?.username,
      displayName: user?.displayName,
      status: user?.status,
      // Only MY namespace's claims — the set this client would be able to
      // mint for the user, not other services' business.
      claims: grants.filter((g) => g.claimKey.split('.')[0] === req.service!.serviceNamespace),
    };
  }

  @Post('users/:userId/claims/sync')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Re-broadcast iam.user.claims.updated for one related user (flush caches now)' })
  async resyncUserClaims(
    @Req() req: Request & { service?: { serviceNamespace: string } },
    @Param('userId') userId: string,
    @Body() _body: unknown,
  ): Promise<void> {
    const member = await this.namespaces.isMember(userId, req.service!.serviceNamespace);
    if (!member) {
      throw new UnauthorizedException('user is not related to this service');
    }
    // ClaimsService owns the fan-out; the public method re-publishes the
    // same event a grant change publishes.
    await this.claimsService.claimsNotify(userId);
  }
}
