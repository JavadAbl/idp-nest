import { Body, Controller, Get, Put, UseGuards, BadRequestException } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsIn } from 'class-validator';
import { AdminGuard } from '#common/guards/admin.guard.js';
import { SecurityEventService } from '../services/security-event.service.js';
import {
  LOGOUT_MODES,
  LogoutSettingsService,
} from '../services/logout-settings.service.js';
import type {
  LogoutMode,
  LogoutSettingsView,
} from '../services/logout-settings.service.js';

/** PUT /api/logout/settings body. */
class UpdateLogoutSettingsDto {
  @IsIn([...LOGOUT_MODES])
  mode!: LogoutMode;
}

/**
 * Logout surface (AdminGuard, full idp.admin — the same trust level as the
 * security rules and token settings): chooses how RP-initiated logout behaves
 * for every client. Writes are audited to the security trail; the provider's
 * logoutSource hook reads the live value on each render, so a save takes
 * effect without a restart.
 */
@ApiTags('Logout')
@Controller('logout')
@UseGuards(AdminGuard)
export class LogoutSettingsController {
  constructor(
    private readonly logoutSettings: LogoutSettingsService,
    private readonly securityEvents: SecurityEventService,
  ) {}

  @Get('settings')
  @ApiOperation({ summary: 'Effective logout flow (choice vs all-apps)' })
  get(): Promise<LogoutSettingsView> {
    return this.logoutSettings.get();
  }

  @Put('settings')
  @ApiOperation({ summary: 'Select the logout flow (takes effect on the next logout page render)' })
  async update(@Body() dto: UpdateLogoutSettingsDto): Promise<LogoutSettingsView> {
    try {
      const result = await this.logoutSettings.update({ mode: dto.mode }, 'admin-api');
      await this.securityEvents.record({
        type: 'logout_settings_updated',
        detail: { mode: dto.mode, effective: result },
      });
      return result;
    } catch (err) {
      if (err instanceof RangeError) throw new BadRequestException(err.message);
      throw err;
    }
  }
}
