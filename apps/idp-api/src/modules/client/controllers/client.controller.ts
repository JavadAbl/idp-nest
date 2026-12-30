import { Controller, Get, Post, Patch, Body, Param, HttpCode, HttpStatus, UseGuards, Query } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiCreatedResponse, ApiOkResponse } from '@nestjs/swagger';
import { plainToInstance } from 'class-transformer';
import { ClientDto, ClientSecretDto, ClientBrokerKeyDto } from '../dto/response/client.dto.js';
import { ClientCreateDto } from '../dto/request/client-create.dto.js';
import { ClientUpdateDto } from '../dto/request/client-update.dto.js';
import { ClientsService } from '../services/client.service.js';
import { AdminGuard, ADMIN_CLAIMS } from '#common/guards/admin.guard.js';
import { RequireAdminClaim } from '#common/guards/require-admin-claim.decorator.js';
import { ApiGetManyQuery, GetManyQuery } from '#common/dto/request/get-many-query.js';
import { ApiGetManyResponse } from '#common/dto/response/get-many-reply.js';

/**
 * OIDC client administration (docs/06): register relying services, issue
 * and rotate their secrets. Secrets are returned ONLY by create and
 * rotate-secret — list endpoints never expose them.
 */
@ApiTags('Clients')
@UseGuards(AdminGuard)
@RequireAdminClaim(ADMIN_CLAIMS.clients)
@Controller('Clients')
export class ClientController {
  constructor(private readonly clientsService: ClientsService) {}

  @Get()
  @ApiOperation({ summary: 'List registered OIDC clients (admin)' })
  @ApiGetManyQuery({ sortBy: ['id', 'clientId', 'clientName', 'serviceNamespace', 'trusted', 'createdAt'] })
  @ApiGetManyResponse(ClientDto)
  async clientGetMany(@Query() query: GetManyQuery) {
    const result = await this.clientsService.clientGetMany(query);
    // strip the secret column before serialization; ClientDto marks it @Exclude
    const items = result.items.map((c) =>
      plainToInstance(
        ClientDto,
        {
          ...c,
          scopeIds: c.scopes.map((s) => s.scope.id),
          scopeNames: c.scopes.map((s) => s.scope.name),
          redirectUris: JSON.parse(c.redirectUris),
          postLogoutRedirectUris: JSON.parse(c.postLogoutRedirectUris),
          backchannelLogoutUris: JSON.parse(c.backchannelLogoutUris),
        },
        { excludeExtraneousValues: true },
      ),
    );
    return { totalCount: result.totalCount, items };
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Register an OIDC client (admin) — secret and brokerKey returned once' })
  @ApiCreatedResponse({ description: 'Client created; clientSecret and brokerKey shown exactly once', type: ClientSecretDto })
  async clientCreate(@Body() payload: ClientCreateDto) {
    const client = await this.clientsService.clientCreate(payload);
    // the ONLY response that carries the secret (and the initial brokerKey)
    return plainToInstance(ClientSecretDto, {
      id: client.id,
      clientId: client.clientId,
      clientSecret: client.clientSecret,
      brokerKey: client.brokerKey ?? undefined,
    });
  }

  @Post(':id/rotate-secret')
  @ApiOperation({ summary: 'Rotate a client secret (admin) — new secret returned once' })
  @ApiOkResponse({ description: 'New secret shown exactly once', type: ClientSecretDto })
  async clientRotateSecret(@Param('id') id: string) {
    const client = await this.clientsService.clientRotateSecret(id);
    return plainToInstance(ClientSecretDto, { id: client.id, clientId: client.clientId, clientSecret: client.clientSecret });
  }

  @Post(':id/rotate-broker-key')
  @ApiOperation({ summary: 'Rotate a client broker HMAC key (admin) — new key returned once' })
  @ApiOkResponse({ description: 'New brokerKey shown exactly once', type: ClientBrokerKeyDto })
  async clientRotateBrokerKey(@Param('id') id: string) {
    const client = await this.clientsService.clientRotateBrokerKey(id);
    return plainToInstance(ClientBrokerKeyDto, {
      id: client.id,
      clientId: client.clientId,
      brokerKey: client.brokerKey,
    });
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update a client: name / redirect URIs (admin)' })
  async clientUpdate(@Param('id') id: string, @Body() payload: ClientUpdateDto) {
    await this.clientsService.clientUpdate(id, payload);
  }
}
