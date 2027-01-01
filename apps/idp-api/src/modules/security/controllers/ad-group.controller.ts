import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { AdminGuard } from '#common/guards/admin.guard.js';
import { AdGroupService } from '../services/ad-group.service.js';
import { mapClaimErrors } from '#modules/claims/controllers/claim-errors.js';
import { ApiGetManyQuery, GetManyQuery } from '#common/dto/request/get-many-query.js';
import { ApiGetManyResponse } from '#common/dto/response/get-many-reply.js';
import { AdGroupResponseDto } from '../dto/ad-group-response.dto.js';

/**
 * Group management (docs/03). AD groups are auto-provisioned from memberOf
 * (login and sync); admins edit rules (namespaces/roles/claims) and may
 * create manual local groups (name postfixed ' (local)') whose membership is
 * managed here.
 *
 *   GET    /ad-groups                 all groups with rules + member count
 *   POST   /ad-groups                 pre-configure an AD group { groupName }
 *   POST   /ad-groups/local           create a LOCAL group (name gets ' (local)')
 *   PATCH  /ad-groups/:id             edit { status?, namespaces?, roleIds? }
 *   PUT    /ad-groups/:id/claims      replace the group's direct claim pattern
 *   DELETE /ad-groups/:id             remove a LOCAL group (AD groups: disable instead)
 *   GET    /ad-groups/:id/members     last-observed / local member users
 *   POST   /ad-groups/:id/members     add a user to a LOCAL group { userId }
 *   DELETE /ad-groups/:id/members/:userId  remove a user from a LOCAL group
 */
@ApiTags('AD Groups')
@UseGuards(AdminGuard)
@Controller('ad-groups')
export class AdGroupController {
  constructor(private readonly groups: AdGroupService) {}

  @Get()
  @ApiOperation({ summary: 'All groups (AD + local) with rules + member counts (admin)' })
  @ApiGetManyQuery({ sortBy: ['id', 'groupName', 'groupKey', 'source', 'status', 'updatedAt'] })
  @ApiGetManyResponse(AdGroupResponseDto)
  async list(@Query() query: GetManyQuery) {
    return mapClaimErrors(() => this.groups.listGroups(query));
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Pre-configure an AD group by its CN (auto-provisioned groups match it) (admin)' })
  async create(@Body() body: { groupName?: string }) {
    return mapClaimErrors(() => this.groups.createGroup(body?.groupName ?? '', 'admin-api'));
  }

  @Post('local')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create a manual LOCAL group (name gets the (local) postfix) (admin)' })
  async createLocal(@Body() body: { groupName?: string }) {
    return mapClaimErrors(() => this.groups.createLocalGroup(body?.groupName ?? '', 'admin-api'));
  }

  @Patch(':id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Update a group status, namespace assignments, or role assignments (admin)' })
  async update(
    @Param('id') id: string,
    @Body()
    body: { status?: unknown; namespaces?: unknown; roleIds?: unknown },
  ) {
    return mapClaimErrors(() => this.groups.updateGroup(id, body ?? {}));
  }

  @Put(':id/claims')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Replace a group claim pattern; an empty list clears it' })
  async setClaims(@Param('id') id: string, @Body() body: { claimKeys?: unknown; expectedClaims?: unknown }) {
    return mapClaimErrors(() => this.groups.setGroupClaimPattern(id, body?.claimKeys, body?.expectedClaims));
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a LOCAL group (admin)' })
  async remove(@Param('id') id: string) {
    await mapClaimErrors(() => this.groups.deleteGroup(id));
  }

  @Get(':id/members')
  @ApiOperation({ summary: 'Members of a group (admin)' })
  async members(@Param('id') id: string) {
    return mapClaimErrors(() => this.groups.groupMembers(id));
  }

  @Post(':id/members')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Add a user to a LOCAL group (admin)' })
  async addMember(@Param('id') id: string, @Body() body: { userId?: string }) {
    return mapClaimErrors(() =>
      this.groups.addLocalMember(id, body?.userId ?? '', 'admin-api'),
    );
  }

  @Delete(':id/members/:userId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Remove a user from a LOCAL group (admin)' })
  async removeMember(@Param('id') id: string, @Param('userId') userId: string) {
    await mapClaimErrors(() => this.groups.removeLocalMember(id, userId));
  }
}
