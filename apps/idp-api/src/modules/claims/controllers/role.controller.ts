import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Put, Query, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { AdminGuard, ADMIN_CLAIMS } from '#common/guards/admin.guard.js';
import { RequireAdminClaim } from '#common/guards/require-admin-claim.decorator.js';
import { RoleService } from '../services/role.service.js';
import { mapClaimErrors } from './claim-errors.js';
import { ApiGetManyQuery, GetManyQuery } from '#common/dto/request/get-many-query.js';
import { ApiGetManyResponse } from '#common/dto/response/get-many-reply.js';
import { RoleResponseDto } from '../dto/role-response.dto.js';

/**
 * Roles (docs/04): named reusable claim collections bound to a single
 * namespace. The admin defines a role once ('hr-editor' → hr.employees.list
 * + update — hr.* only), then assigns it to many users instead of granting
 * each claim per user. Routes mirror the Scopes controller (a role is its
 * user-side counterpart).
 */
@ApiTags('Claims')
@UseGuards(AdminGuard)
@RequireAdminClaim(ADMIN_CLAIMS.claims)
@Controller('roles')
export class RoleController {
  constructor(private readonly roles: RoleService) {}

  @Get()
  @ApiOperation({ summary: 'All roles with claim sets, namespaces and holder counts (admin)' })
  @ApiGetManyQuery({ sortBy: ['id', 'name', 'description', 'createdAt', 'updatedAt'] })
  @ApiGetManyResponse(RoleResponseDto)
  async list(@Query() query: GetManyQuery) {
    return mapClaimErrors(() => this.roles.listRolesGetMany(query));
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create a role: name + claim keys of ONE namespace, validated like direct grants' })
  async create(
    @Body() body: { name?: string; claimKeys?: unknown; description?: string },
  ) {
    return mapClaimErrors(() =>
      this.roles.createRole(
        body?.name ?? '',
        body?.claimKeys,
        'bootstrap-admin',
        body?.description?.trim() || undefined,
      ),
    );
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update role name or description' })
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: { name?: string; description?: string | null },
  ) {
    return mapClaimErrors(() => this.roles.updateRole(id, body));
  }

  @Put(':id/claims')
  @ApiOperation({ summary: 'Replace a role claim pattern; an empty list clears the role pattern' })
  async setClaims(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: { claimKeys?: unknown; expectedClaims?: unknown },
  ) {
    return mapClaimErrors(() => this.roles.setRoleClaimPattern(id, body?.claimKeys, 'bootstrap-admin', body?.expectedClaims));
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a role — holders lose its keys (assignments cascade)' })
  async remove(@Param('id', ParseUUIDPipe) id: string) {
    return mapClaimErrors(() => this.roles.deleteRole(id));
  }

  // -- assignment (kept under the role, not users/:id — mirrors how
  //    Scopes uses its own root) -----------------------------------

  @Post(':id/assign')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Assign one role to many users; per-user failures reported, not thrown' })
  async assign(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: { userIds: string[]; reason?: string },
  ) {
    return mapClaimErrors(() =>
      this.roles.assignRole(id, body.userIds ?? [], 'bootstrap-admin', body.reason ?? 'admin console'),
    );
  }

  @Delete(':id/assign/:userId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: "Remove ONE user's assignment — direct grants are untouched" })
  async unassign(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('userId', ParseUUIDPipe) userId: string,
  ) {
    return mapClaimErrors(() => this.roles.unassignRole(id, userId));
  }

  // -- per-user role views (the console's user drawer) ----------

  @Get('users/:userId')
  @ApiOperation({ summary: "Roles a user holds, with each role's claim keys" })
  async userRoles(@Param('userId', ParseUUIDPipe) userId: string) {
    return mapClaimErrors(() => this.roles.rolesForUser(userId));
  }
}
