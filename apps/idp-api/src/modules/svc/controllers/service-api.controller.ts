import {
  Body,
  Controller,
  ForbiddenException,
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
import { mapSvcErrors } from './svc-errors.js';

/**
 * The service-facing REST surface (docs/06). Auth: HTTP Basic over TLS —
 * `clientId:clientSecret` (the client_secret_basic pair). The guard resolves
 * the OidcClient row and attaches it as `req.service`; every handler derives
 * the namespace from THAT row (never from the URL), so a client can only
 * ever see its own slice.
 *
 * READS — open to every registered client:
 *   GET  /svc/me/users                -> related users (members of my namespace)
 *   GET  /svc/me/catalog              -> my catalog claims (my namespace only)
 *   GET  /svc/me/users/:userId/claims -> a related user's claims (mine only)
 *
 * WRITE — TRUSTED clients only (docs/06):
 *   POST /svc/me/users/:userId/claims -> replace-exact set of the user's
 *                                       claims in MY namespace. Trust is a
 *                                       console decision; a client can never
 *                                       grant it to itself. Namespace
 *                                       memberships remain console-only —
 *                                       there is deliberately no write route
 *                                       for them here.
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

  // -- my related users (READ) ------------------------------------

  @Get('users')
  @ApiOperation({ summary: 'Users related to this client (members of its namespace), paged' })
  async myUsers(
    @Req() req: SvcRequest,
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

  // -- my catalog claims (READ) -----------------------------------

  @Get('catalog')
  @ApiOperation({ summary: "This client's own catalog claims (its namespace only, approved)" })
  async myCatalog(@Req() req: SvcRequest) {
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

  // -- my users' claims (READ) ------------------------------------

  @Get('users/:userId/claims')
  @ApiOperation({ summary: "A related user's claims — 401 if the user is not a member of my namespace" })
  async userClaims(@Req() req: SvcRequest, @Param('userId') userId: string) {
    // Membership check FIRST: a client must not learn anything (not even
    // claim counts) about users outside its namespace.
    await this.assertRelated(req, userId);
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { username: true, displayName: true, status: true },
    });
    const grants = await this.prisma.grant.findMany({
      where: { userId },
      select: { claimKey: true, grantedBy: true, reason: true, createdAt: true },
      orderBy: { claimKey: 'asc' },
    });
    // Bundle-assigned keys count exactly like grants here (union at mint,
    // docs/04): the client sees the set it could mint for the user. A
    // bundle key is marked provenance 'bundle' so the caller can tell
    // curated collections apart from per-user grants.
    const bundleRows = await this.prisma.userClaimBundle.findMany({
      where: { userId },
      include: { bundle: { include: { claims: { select: { claimKey: true } } } } },
    });
    const bundleClaims = bundleRows.flatMap((r) =>
      r.bundle.claims.map((c) => ({
        claimKey: c.claimKey,
        grantedBy: `bundle:${r.bundle.name}`,
        reason: null,
        createdAt: r.assignedAt,
      })),
    );
    const all = [...grants, ...bundleClaims].sort((a, b) => a.claimKey.localeCompare(b.claimKey));
    return {
      userId,
      username: user?.username,
      displayName: user?.displayName,
      status: user?.status,
      // Only MY namespace's claims — the set this client would be able to
      // mint for the user, not other services' business.
      claims: all.filter((g) => g.claimKey.split('.')[0] === req.service!.serviceNamespace),
    };
  }

  // -- my users' claims (WRITE — trusted only) ---------------------

  @Post('users/:userId/claims')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'TRUSTED clients only: replace-exact set of a related user\u2019s claims in my namespace',
    description:
      'Body: { claims: string[] } — the list IS the user\u2019s claim set in this client\u2019s namespace afterwards. ' +
      'Guardrails: own-namespace keys only, approved catalog only, related (member) users only, active users only. ' +
      '403 when the client is not trusted — trust is granted in the admin console and can never be self-assigned.',
  })
  async setUserClaims(@Req() req: SvcRequest, @Param('userId') userId: string, @Body() body: { claims?: string[] }) {
    // Trust gate first: for an untrusted client the 403 must not depend on
    // whether the user exists — no existence oracle.
    if (!req.service!.trusted) {
      throw new ForbiddenException('this service is not trusted — ask an admin to mark it trusted in the console');
    }
    return mapSvcErrors(() =>
      this.claimsService
        .claimsSetByClient(req.service!.clientId, req.service!.serviceNamespace, userId, body?.claims ?? [])
        .then((r) => ({ userId, ...r })),
    );
  }

  /** Shared membership assertion for the per-user routes. */
  private async assertRelated(req: SvcRequest, userId: string): Promise<true> {
    const member = await this.namespaces.isMember(userId, req.service!.serviceNamespace);
    if (!member) {
      throw new UnauthorizedException('user is not related to this service');
    }
    return true;
  }
}

/** The request shape after ServiceAuthGuard ran. */
type SvcRequest = Request & {
  service?: { id: string; clientId: string; serviceNamespace: string; trusted: boolean };
};
