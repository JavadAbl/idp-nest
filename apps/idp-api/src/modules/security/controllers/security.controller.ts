import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { AdminGuard } from '#common/guards/admin.guard.js';
import { SecurityEventService } from '../services/security-event.service.js';

/**
 * Security surface (AdminGuard): the audit trail reader (docs/09 Phase 4).
 * AD group management lives on /api/ad-groups (AdGroupController).
 */
@Controller('security')
@UseGuards(AdminGuard)
export class SecurityController {
  constructor(private readonly securityEvents: SecurityEventService) {}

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
}
