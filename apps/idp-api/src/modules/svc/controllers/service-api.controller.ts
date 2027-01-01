import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { ApiBody, ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';
import { ClaimsServiceContract } from '#modules/claims/contracts/claims-service.contract.js';
import { NamespaceService } from '#modules/claims/services/namespace.service.js';
import { RoleService } from '#modules/claims/services/role.service.js';
import { UsersServiceContract } from '#modules/user/contracts/user-service.contract.js';
import { ServiceAuthGuard } from '#common/guards/service-auth.guard.js';
import { qualifyClientName } from '#common/utils/client-name.js';
import { mapSvcErrors } from './svc-errors.js';
import { ApiGetManyQuery, GetManyQuery } from '#common/dto/request/get-many-query.js';
import { ApiGetManyResponse } from '#common/dto/response/get-many-reply.js';
import { buildFindManyArgs } from '#common/utils/prisma-util.js';
import {
  AssignRoleRequestDto,
  AssignRoleResponseDto,
  ChangePasswordRequestDto,
  ChangePasswordResponseDto,
  CreateRoleRequestDto,
  CreateUserRequestDto,
  CreateUserResponseDto,
  RoleResponseDto,
  SetUserClaimsRequestDto,
  SetUserClaimsResponseDto,
  SetRoleClaimsRequestDto,
  SetUserStatusRequestDto,
  SetUserStatusResponseDto,
  SvcUserDto,
  CatalogEntryDto,
  UpdateRoleRequestDto,
  UserClaimsResponseDto,
} from '../dto/svc-api.dto.js';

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
 *   GET  /svc/me/users/:userId/roles  -> a related user's roles in my namespace
 *   GET  /svc/me/roles                -> my namespace's roles
 *
 * WRITE — TRUSTED clients only (docs/06):
 *   POST   /svc/me/users                   -> create a local user bound to MY
 *                                             namespace (permanent password)
 *   PATCH  /svc/me/users/:userId/password  -> change a local related user's
 *                                             password (own namespace only)
 *   PUT    /svc/me/users/:userId/claims    -> replace-exact set of the user's
 *                                             claims in MY namespace.
 *   POST   /svc/me/roles                   -> create a role in MY namespace
 *   PATCH  /svc/me/roles/:roleId           -> edit a role in MY namespace
 *   DELETE /svc/me/roles/:roleId           -> delete a role in MY namespace
 *   POST   /svc/me/roles/:roleId/assign    -> assign it to related users
 *   DELETE /svc/me/roles/:roleId/assign/:userId -> unassign one related user
 *
 * Trust is a console decision; a client can never grant it to itself.
 * Namespace memberships after creation remain console-only — a trusted client
 * can create a user (which gets exactly its own namespace) and change the
 * password of any local user holding its namespace, but cannot edit any other
 * user field or add/remove memberships.
 */
@ApiTags('svc')
@UseGuards(ServiceAuthGuard)
@Controller('svc/me')
export class ServiceApiController {
  constructor(
    private readonly prisma: PrismaProvider,
    private readonly namespaces: NamespaceService,
    private readonly claimsService: ClaimsServiceContract,
    private readonly roles: RoleService,
    private readonly users: UsersServiceContract,
  ) {}

  // -- my related users (READ) ------------------------------------

  @Get('users')
  @ApiOperation({ summary: 'Users related to this client (members of its namespace), paged' })
  @ApiGetManyQuery({ sortBy: ['userId', 'service', 'status', 'createdAt', 'assignedBy'] })
  @ApiGetManyResponse(SvcUserDto)
  async myUsers(
    @Req() req: SvcRequest,
    @Query() query: GetManyQuery,
  ) {
    const result = await this.namespaces.membersOf(req.service!.serviceNamespace, query);
    const items = result.items.map((u) => ({
        id: u.id,
        username: u.username,
        email: u.email,
        displayName: u.displayName,
        source: u.source,
        status: u.status,
        adEnabled: u.adEnabled,
        namespaceStatus: u.namespaceStatus,
        effectiveStatus:
          u.status === 'active' && u.adEnabled !== false && u.namespaceStatus === 'active'
            ? 'active'
            : 'disabled',
        memberSince: u.assignedAt,
      }));
    return { totalCount: result.totalCount, items };
  }

  // -- my catalog claims (READ) -----------------------------------

  @Get('catalog')
  @ApiOperation({ summary: "This client's own catalog claims (its namespace only, approved)" })
  @ApiGetManyQuery({ sortBy: ['key', 'title', 'controller', 'action', 'syncedAt'] })
  @ApiGetManyResponse(CatalogEntryDto)
  async myCatalog(@Req() req: SvcRequest, @Query() query: GetManyQuery) {
    const ns = req.service!.serviceNamespace;
    const args = buildFindManyArgs<'ClaimCatalogEntry'>(query, {
      where: { service: ns, status: 'approved' },
      searchableFields: ['key', 'title', 'controller', 'action'],
      sortableFields: ['key', 'title', 'controller', 'action', 'syncedAt'],
      defaultOrderBy: [{ controller: 'asc' }, { action: 'asc' }, { key: 'asc' }],
    });
    const [entries, totalCount] = await Promise.all([
      this.prisma.claimCatalogEntry.findMany(args),
      this.prisma.claimCatalogEntry.count({ where: args.where }),
    ]);
    const items = entries.map((e) => ({
      key: e.key,
      title: e.title,
      controller: e.controller,
      action: e.action,
      declaredAt: e.syncedAt,
    }));
    return { totalCount, items };
  }

  // -- my users' claims (READ) ------------------------------------

  @Get('users/:userId/claims')
  @ApiOperation({ summary: "A related user's claims — 401 if the user is not a member of my namespace" })
  @ApiOkResponse({ type: UserClaimsResponseDto })
  async userClaims(@Req() req: SvcRequest, @Param('userId') userId: string) {
    // Membership check FIRST: a client must not learn anything (not even
    // claim counts) about users outside its namespace.
    await this.assertRelated(req, userId);
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { username: true, displayName: true, status: true },
    });
    const namespaceStatus = await this.namespaces.membershipStatus(userId, req.service!.serviceNamespace);
    const [sources, directClaims] = await Promise.all([
      this.claimsService.claimsGetSourcesForUser(userId),
      this.claimsService.claimsListForUser(userId),
    ]);
    const all = sources.filter((source) => source.claimKey.split('.')[0] === req.service!.serviceNamespace);
    return {
      userId,
      username: user?.username,
      displayName: user?.displayName,
      status: user?.status,
      namespaceStatus: namespaceStatus?.status ?? null,
      // Return every contribution for attribution and a direct-only pattern
      // that clients can safely round-trip through the replacement endpoint.
      claims: all,
      directClaims: directClaims.filter((key) => key.split('.')[0] === req.service!.serviceNamespace),
    };
  }

  // -- my users (WRITE — trusted only) ----------------------------

  @Post('users')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'TRUSTED clients only: create a local user bound to my namespace',
    description:
      'Body: { username, password, email?, displayName? } — creates a local account with a permanent password and ' +
      'exactly this client\u2019s namespace membership. The stored username is namespaced as ' +
      '`<serviceNamespace>_<username>` (an already-prefixed username is not doubled). Namespace is derived from ' +
      'the authenticated client row, never the body. 403 when the client is not trusted; 409 when the username ' +
      'already exists.',
  })
  @ApiBody({ type: CreateUserRequestDto })
  @ApiCreatedResponse({ type: CreateUserResponseDto })
  async createUser(
    @Req() req: SvcRequest,
    @Body() body: CreateUserRequestDto,
  ) {
    this.assertTrusted(req);
    const rawUsername = typeof body?.username === 'string' ? body.username.trim() : '';
    const password = typeof body?.password === 'string' ? body.password : '';
    const email = typeof body?.email === 'string' ? body.email.trim() : undefined;
    const displayName = typeof body?.displayName === 'string' ? body.displayName.trim() : undefined;
    if (rawUsername.length < 3 || rawUsername.length > 100) {
      throw new BadRequestException('username must be 3–100 characters');
    }
    if (password.length < 10 || password.length > 128) {
      throw new BadRequestException('password must be 10–128 characters');
    }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new BadRequestException('email is not a valid address');
    }
    if (displayName !== undefined && displayName.length > 200) {
      throw new BadRequestException('displayName must be at most 200 characters');
    }

    const actor = `svc:${req.service!.clientId}`;
    const username = qualifyClientName(req.service!.serviceNamespace, rawUsername);
    const user = await this.users.userCreateLocal({
      username,
      password,
      ...(email ? { email } : {}),
      ...(displayName ? { displayName } : {}),
      createdBy: actor,
      namespaces: [req.service!.serviceNamespace],
      namespacesAssignedBy: actor,
    });
    return {
      id: user.id,
      username: user.username,
      email: user.email,
      displayName: user.displayName,
      source: user.source,
      status: user.status,
      namespaces: [req.service!.serviceNamespace],
    };
  }

  @Patch('users/:userId/password')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "TRUSTED clients only: change a related local user's password",
    description:
      'Body: { password } (10–128). The target must hold this client\u2019s namespace; unknown and non-member users ' +
      'both return 404 (no existence oracle). AD users return 409 — their password is managed in the directory.',
  })
  @ApiBody({ type: ChangePasswordRequestDto })
  @ApiOkResponse({ type: ChangePasswordResponseDto })
  async changeUserPassword(
    @Req() req: SvcRequest,
    @Param('userId') userId: string,
    @Body() body: ChangePasswordRequestDto,
  ) {
    this.assertTrusted(req);
    const password = typeof body?.password === 'string' ? body.password : '';
    if (password.length < 10 || password.length > 128) {
      throw new BadRequestException('password must be 10–128 characters');
    }
    await this.users.userChangeLocalPasswordForNamespace(
      req.service!.serviceNamespace,
      userId,
      password,
    );
    return { userId, passwordChanged: true };
  }

  @Patch('users/:userId/status')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'TRUSTED clients only: set a related user\u2019s status inside my namespace',
    description:
      'Body: { status: \'active\' | \'disabled\' }. Changes ONLY the caller\u2019s namespace membership status; ' +
      'other namespaces and the global account status are untouched. The target must hold this client\u2019s namespace; ' +
      'unknown and non-member users both return 404 (no existence oracle). A global or AD disable always wins: ' +
      'enabling a membership never overrides User.status=\'disabled\' or adEnabled=false. ' +
      '403 when the client is not trusted.',
  })
  @ApiBody({ type: SetUserStatusRequestDto })
  @ApiOkResponse({ type: SetUserStatusResponseDto })
  async setUserStatus(
    @Req() req: SvcRequest,
    @Param('userId') userId: string,
    @Body() body: SetUserStatusRequestDto,
  ) {
    this.assertTrusted(req);
    const status = body?.status;
    if (status !== 'active' && status !== 'disabled') {
      throw new BadRequestException("status must be 'active' or 'disabled'");
    }
    const namespace = req.service!.serviceNamespace;
    const actor = `svc:${req.service!.clientId}`;
    // Own-namespace only: the namespace comes from the authenticated client
    // row, never the request. Unknown and non-member users map to the same 404
    // so the client cannot probe user existence.
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
    const membership = await this.namespaces.membershipStatus(userId, namespace);
    if (!user || !membership) {
      throw new NotFoundException('user not found');
    }
    await this.namespaces.setNamespaceStatus(userId, namespace, status, actor);
    return { userId, namespace, status };
  }

  // -- my users' claims (WRITE — trusted only) ---------------------

  @Put('users/:userId/claims')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'TRUSTED clients only: replace-exact set of a related user\u2019s claims in my namespace',
    description:
      'Body: { claims: string[], expectedClaims?: string[] } — replaces only direct grants in this client\u2019s namespace. ' +
      'Guardrails: own-namespace keys only, approved catalog only, related (member) users only, active users only. ' +
      '403 when the client is not trusted — trust is granted in the admin console and can never be self-assigned.',
  })
  @ApiBody({ type: SetUserClaimsRequestDto })
  @ApiOkResponse({ type: SetUserClaimsResponseDto })
  async setUserClaims(@Req() req: SvcRequest, @Param('userId') userId: string, @Body() body: SetUserClaimsRequestDto) {
    // Trust gate first: for an untrusted client the 403 must not depend on
    // whether the user exists — no existence oracle.
    if (!req.service!.trusted) {
      throw new ForbiddenException('this service is not trusted — ask an admin to mark it trusted in the console');
    }
    return mapSvcErrors(() =>
      this.claimsService
        .claimsSetByClient(req.service!.clientId, req.service!.serviceNamespace, userId, body?.claims, body?.expectedClaims)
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

  // -- my roles (READ) --------------------------------------------

  @Get('roles')
  @ApiOperation({ summary: "This client's roles (its namespace only)" })
  @ApiGetManyQuery({ sortBy: ['id', 'name', 'description', 'createdAt', 'updatedAt'] })
  @ApiGetManyResponse(RoleResponseDto)
  async myRoles(@Req() req: SvcRequest, @Query() query: GetManyQuery) {
    return mapSvcErrors(() => this.roles.listRolesInNamespaceGetMany(req.service!.serviceNamespace, query));
  }

  @Get('users/:userId/roles')
  @ApiOperation({ summary: "A related user's roles in my namespace" })
  @ApiOkResponse({ type: [RoleResponseDto] })
  async userRoles(@Req() req: SvcRequest, @Param('userId') userId: string) {
    await this.assertRelated(req, userId);
    return mapSvcErrors(() => this.roles.rolesForUserInNamespace(req.service!.serviceNamespace, userId));
  }

  // -- my roles (WRITE — trusted only) ----------------------------

  private assertTrusted(req: SvcRequest): void {
    if (!req.service!.trusted) {
      throw new ForbiddenException('this service is not trusted — ask an admin to mark it trusted in the console');
    }
  }

  @Post('roles')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'TRUSTED clients only: create a role in my namespace',
    description:
      'Body: { name, claimKeys, description? } — every claim key must belong to this client\u2019s namespace and be in the approved catalog. ' +
      'The stored role name is namespaced as `<serviceNamespace>_<name>` (an already-prefixed name is not doubled). ' +
      '403 when the client is not trusted.',
  })
  @ApiBody({ type: CreateRoleRequestDto })
  @ApiCreatedResponse({ type: RoleResponseDto })
  async createRole(
    @Req() req: SvcRequest,
    @Body() body: CreateRoleRequestDto,
  ) {
    this.assertTrusted(req);
    return mapSvcErrors(() =>
      this.roles.createRoleInNamespace(
        req.service!.serviceNamespace,
        body?.name ?? '',
        body?.claimKeys,
        `svc:${req.service!.clientId}`,
        body?.description?.trim() || undefined,
      ),
    );
  }

  @Patch('roles/:roleId')
  @ApiOperation({ summary: 'TRUSTED clients only: edit role metadata in my namespace' })
  @ApiBody({ type: UpdateRoleRequestDto })
  @ApiOkResponse({ type: RoleResponseDto })
  async updateRole(
    @Req() req: SvcRequest,
    @Param('roleId') roleId: string,
    @Body() body: UpdateRoleRequestDto,
  ) {
    this.assertTrusted(req);
    return mapSvcErrors(() =>
      this.roles.updateRoleInNamespace(
        req.service!.serviceNamespace,
        roleId,
        body ?? {},
      ),
    );
  }

  @Put('roles/:roleId/claims')
  @ApiOperation({ summary: 'TRUSTED clients only: replace a role claim pattern in my namespace' })
  @ApiBody({ type: SetRoleClaimsRequestDto })
  @ApiOkResponse({ type: RoleResponseDto })
  async setRoleClaims(
    @Req() req: SvcRequest,
    @Param('roleId') roleId: string,
    @Body() body: SetRoleClaimsRequestDto,
  ) {
    this.assertTrusted(req);
    return mapSvcErrors(() =>
      this.roles.setRoleClaimPatternInNamespace(
        req.service!.serviceNamespace,
        roleId,
        body?.claimKeys,
        `svc:${req.service!.clientId}`,
        body?.expectedClaims,
      ),
    );
  }

  @Delete('roles/:roleId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'TRUSTED clients only: delete a role in my namespace' })
  async deleteRole(@Req() req: SvcRequest, @Param('roleId') roleId: string) {
    this.assertTrusted(req);
    return mapSvcErrors(() => this.roles.deleteRoleInNamespace(req.service!.serviceNamespace, roleId));
  }

  @Post('roles/:roleId/assign')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'TRUSTED clients only: assign a role in my namespace to related users',
    description:
      'Body: { userIds: string[], reason? }. Per-user skips are reported, not thrown; non-members get the same skip reason as unknown ids (no user-existence oracle).',
  })
  @ApiBody({ type: AssignRoleRequestDto })
  @ApiOkResponse({ type: AssignRoleResponseDto })
  async assignRole(
    @Req() req: SvcRequest,
    @Param('roleId') roleId: string,
    @Body() body: AssignRoleRequestDto,
  ) {
    this.assertTrusted(req);
    return mapSvcErrors(() =>
      this.roles.assignRoleInNamespace(
        req.service!.serviceNamespace,
        roleId,
        body?.userIds ?? [],
        `svc:${req.service!.clientId}`,
        body?.reason ?? 'trusted service write',
      ),
    );
  }

  @Delete('roles/:roleId/assign/:userId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: "TRUSTED clients only: remove one related user's assignment" })
  async unassignRole(
    @Req() req: SvcRequest,
    @Param('roleId') roleId: string,
    @Param('userId') userId: string,
  ) {
    this.assertTrusted(req);
    return mapSvcErrors(() => this.roles.unassignRoleInNamespace(req.service!.serviceNamespace, roleId, userId));
  }
}

/** The request shape after ServiceAuthGuard ran. */
type SvcRequest = Request & {
  service?: { id: string; clientId: string; serviceNamespace: string; trusted: boolean };
};
