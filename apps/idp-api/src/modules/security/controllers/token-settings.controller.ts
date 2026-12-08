import { Body, Controller, Get, HttpCode, HttpStatus, Post, Put, UseGuards, BadRequestException } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsInt, IsOptional, Min } from 'class-validator';
import { AdminGuard } from '#common/guards/admin.guard.js';
import { SecurityEventService } from '../services/security-event.service.js';
import {
  TokenSettingsService,
  TokenSettingsView,
  TOKEN_TTL_MIN,
} from '../services/token-settings.service.js';

/** PUT /api/tokens/settings body — every field optional (partial update),
 *  minimums mirroring the boot-time Joi schema (oidc.config.ts). */
class UpdateTokenSettingsDto {
  @IsOptional()
  @IsInt()
  @Min(TOKEN_TTL_MIN.access)
  accessTtl?: number;

  @IsOptional()
  @IsInt()
  @Min(TOKEN_TTL_MIN.refresh)
  refreshTtl?: number;

  @IsOptional()
  @IsInt()
  @Min(TOKEN_TTL_MIN.session)
  sessionTtl?: number;
}

/**
 * Tokens surface (AdminGuard, full idp.admin — the same trust level as the
 * security rules): runtime token-lifetime settings for the console's Tokens
 * section. Writes are audited to the security trail.
 */
@ApiTags('Tokens')
@Controller('tokens')
@UseGuards(AdminGuard)
export class TokenSettingsController {
  constructor(
    private readonly tokenSettings: TokenSettingsService,
    private readonly securityEvents: SecurityEventService,
  ) {}

  @Get('settings')
  @ApiOperation({ summary: 'Effective token lifetimes (env defaults vs console overrides)' })
  get(): Promise<TokenSettingsView> {
    return this.tokenSettings.get();
  }

  @Put('settings')
  @ApiOperation({ summary: 'Update token lifetimes (takes effect on the next issued token)' })
  async update(@Body() dto: UpdateTokenSettingsDto): Promise<TokenSettingsView> {
    try {
      const result = await this.tokenSettings.update(dto, 'admin-api');
      await this.securityEvents.record({
        type: 'token_settings_updated',
        detail: {
          changed: dto,
          effective: result,
        },
      });
      return result;
    } catch (err) {
      // The service re-checks the minimums defensively (last line of defense
      // against a missing/lenient pipe); surface those as 400s, not 500s.
      if (err instanceof RangeError) throw new BadRequestException(err.message);
      throw err;
    }
  }

  /** Reset overrides → back to env boot defaults. 204: the next GET shows
   *  the env values, so there is nothing to return. */
  @Post('settings/reset')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Drop console overrides — back to env boot defaults' })
  async reset(): Promise<void> {
    await this.tokenSettings.reset('admin-api');
    await this.securityEvents.record({
      type: 'token_settings_reset',
      detail: { note: 'back to env boot defaults' },
    });
  }
}
