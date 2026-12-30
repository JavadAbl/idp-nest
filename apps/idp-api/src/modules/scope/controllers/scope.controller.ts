import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ScopesService } from '../services/scope.service.js';
import { ScopeCreateDto } from '../dto/request/scope-create.dto.js';
import { ScopeUpdateDto } from '../dto/request/scope-update.dto.js';
import { AdminGuard, ADMIN_CLAIMS } from '#common/guards/admin.guard.js';
import { RequireAdminClaim } from '#common/guards/require-admin-claim.decorator.js';
import { ApiGetManyQuery, GetManyQuery } from '#common/dto/request/get-many-query.js';
import { ApiGetManyResponse } from '#common/dto/response/get-many-reply.js';
import { ScopeResponseDto } from '../dto/response/scope-response.dto.js';

/**
 * Claim-scope administration (docs/06): scopes bundle service namespaces and
 * gate client token claims. Guarded by the clients claim — scopes and client
 * registration are one administrative surface (which service may see what).
 */
@ApiTags('Scopes')
@UseGuards(AdminGuard)
@RequireAdminClaim(ADMIN_CLAIMS.clients)
@Controller('Scopes')
export class ScopeController {
  constructor(private readonly scopesService: ScopesService) {}

  @Get()
  @ApiOperation({ summary: 'List claim scopes with their services and bound clients' })
  @ApiGetManyQuery({ sortBy: ['id', 'name', 'description', 'createdAt'] })
  @ApiGetManyResponse(ScopeResponseDto)
  async scopeGetMany(@Query() query: GetManyQuery) {
    return this.scopesService.scopeGetMany(query);
  }

  // BEFORE @Get(':id') — 'namespaces' would otherwise be read as an id
  @Get('namespaces')
  @ApiOperation({ summary: 'Every known service namespace (clients ∪ claim catalog) for the console pickers' })
  async scopeNamespaces() {
    return this.scopesService.scopeNamespaces();
  }

  @Get(':id')
  @ApiOperation({ summary: 'One scope' })
  async scopeGetOne(@Param('id') id: string) {
    return this.scopesService.scopeGetOne(id);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create a scope (name + service namespaces)' })
  async scopeCreate(@Body() payload: ScopeCreateDto) {
    return this.scopesService.scopeCreate(payload);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update a scope (name / description / services)' })
  async scopeUpdate(@Param('id') id: string, @Body() payload: ScopeUpdateDto) {
    return this.scopesService.scopeUpdate(id, payload);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete a scope (refuses while clients are bound)' })
  async scopeDelete(@Param('id') id: string) {
    await this.scopesService.scopeDelete(id);
  }
}
