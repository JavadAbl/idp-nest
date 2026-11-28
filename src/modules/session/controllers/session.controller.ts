import { Controller, Get, Post, Param, HttpCode, HttpStatus } from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { SessionRegistryService } from '../services/session-registry.service.js';
import { UseGuards } from '@nestjs/common';
import { AdminGuard, ADMIN_CLAIMS } from '#common/guards/admin.guard.js';
import { RequireAdminClaim } from '#common/guards/require-admin-claim.decorator.js';

/**
 * Admin session surface (docs/05): who's logged in + force logout.
 * Phase 2 adds the idp.admin.* guard.
 */
@ApiTags('Sessions')
@UseGuards(AdminGuard)
@RequireAdminClaim(ADMIN_CLAIMS.sessions)
@Controller('sessions')
export class SessionController {
  constructor(private readonly registry: SessionRegistryService) {}

  @Get()
  @ApiOperation({ summary: 'Active sessions (optionally per user)' })
  sessionGetActive(): Promise<Awaited<ReturnType<SessionRegistryService['sessionGetActive']>>> {
    return this.registry.sessionGetActive();
  }

  @Post(':sessionId/revoke')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Force logout a session' })
  async sessionRevoke(@Param('sessionId') sessionId: string): Promise<void> {
    await this.registry.sessionRevoke(sessionId, 'bootstrap-admin');
  }

  @Post('users/:userId/revoke-all')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: "Force logout all of a user's sessions" })
  async sessionRevokeAll(@Param('userId') userId: string): Promise<void> {
    await this.registry.sessionRevokeAllForUser(userId, 'bootstrap-admin');
  }
}
