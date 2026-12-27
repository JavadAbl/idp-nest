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
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { AdminGuard } from '#common/guards/admin.guard.js';
import { AdGroupService } from '../services/ad-group.service.js';
import { mapClaimErrors } from '#modules/claims/controllers/claim-errors.js';

/**
 * AD group management (docs/03). Groups are auto-provisioned from memberOf
 * (login and sync) — the admin only edits rules (namespaces/roles/claims).
 *
 *   GET    /ad-groups                 all AD groups with rules + member count
 *   POST   /ad-groups                 create a group config { groupName }
 *   PATCH  /ad-groups/:id             edit { status?, namespaces?, roleIds?, claimKeys? }
 *   DELETE /ad-groups/:id             remove a group config
 *   GET    /ad-groups/:id/members     last-observed member users
 */
@ApiTags('AD Groups')
@UseGuards(AdminGuard)
@Controller('ad-groups')
export class AdGroupController {
  constructor(private readonly groups: AdGroupService) {}

  @Get()
  @ApiOperation({ summary: 'All AD groups with rules + member counts (admin)' })
  async list() {
    return mapClaimErrors(() => this.groups.listGroups());
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create an AD group config by its AD group CN (admin)' })
  async create(@Body() body: { groupName?: string }) {
    return mapClaimErrors(() => this.groups.createGroup(body?.groupName ?? '', 'admin-api'));
  }

  @Patch(':id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Update an AD group\u2019s status, namespaces, roles, claims (admin)' })
  async update(
    @Param('id') id: string,
    @Body()
    body: { status?: unknown; namespaces?: unknown; roleIds?: unknown; claimKeys?: unknown },
  ) {
    return mapClaimErrors(() => this.groups.updateGroup(id, body ?? {}));
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete an AD group config (admin)' })
  async remove(@Param('id') id: string) {
    await mapClaimErrors(() => this.groups.deleteGroup(id));
  }

  @Get(':id/members')
  @ApiOperation({ summary: 'Users currently observed in this AD group (admin)' })
  async members(@Param('id') id: string) {
    return mapClaimErrors(() => this.groups.groupMembers(id));
  }
}
