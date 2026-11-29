import { Body, Controller, Delete, Get, Param, Post, Query, HttpCode, HttpStatus } from '@nestjs/common';
import { AdminGuard } from '#common/guards/admin.guard.js';
import { UseGuards } from '@nestjs/common';
import { SecurityEventService } from '../services/security-event.service.js';
import { GroupClaimService } from '../services/group-claim.service.js';

/**
 * Security surface (AdminGuard): the audit trail reader and the AD
 * group→claim rule manager (docs/09 Phase 4).
 */
@Controller('security')
@UseGuards(AdminGuard)
export class SecurityController {
  constructor(
    private readonly securityEvents: SecurityEventService,
    private readonly groupClaims: GroupClaimService,
  ) {}

  // ── audit trail ────────────────────────────────────────────

  @Get('events')
  events(
    @Query('type') type?: string,
    @Query('userId') userId?: string,
    @Query('limit') limit?: string,
  ) {
    return this.securityEvents.list({
      type,
      userId,
      limit: limit ? Number(limit) : undefined,
    });
  }

  // ── group → claim rules ────────────────────────────────────

  @Get('group-rules')
  rulesList() {
    return this.groupClaims.rulesList();
  }

  @Post('group-rules')
  @HttpCode(HttpStatus.CREATED)
  async ruleCreate(
    @Body() body: { groupName?: string; claimKey?: string },
  ) {
    // approvedBy: the admin guard has already authenticated the caller.
    return this.groupClaims.ruleCreate(body.groupName ?? '', body.claimKey ?? '', 'admin-api');
  }

  @Delete('group-rules/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async ruleDelete(@Param('id') id: string) {
    await this.groupClaims.ruleDelete(id);
  }
}
