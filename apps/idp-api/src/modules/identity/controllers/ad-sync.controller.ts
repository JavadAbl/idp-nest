import { Controller, Get, Post, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { AdminGuard, ADMIN_CLAIMS } from '#common/guards/admin.guard.js';
import { RequireAdminClaim } from '#common/guards/require-admin-claim.decorator.js';
import { AdSyncService } from '../services/ad-sync.service.js';

/**
 * Directory import surface (docs/03). Guarded like the user admin endpoints —
 * a sync creates users, so it sits behind `idp.admin.users`.
 *
 * POST /ad/sync         run the import now (409 while one is already running)
 * GET  /ad/sync/status  last runs + whether a run is in flight
 * GET  /ad/directory    live preview of the DC listing, nothing persisted
 */
@ApiTags('AD Sync')
@UseGuards(AdminGuard)
@RequireAdminClaim(ADMIN_CLAIMS.users)
@Controller('ad')
export class AdSyncController {
  constructor(private readonly adSync: AdSyncService) {}

  @Post('sync')
  @ApiOperation({ summary: 'Import every account from the directory (admin)' })
  sync() {
    return this.adSync.syncNow();
  }

  @Get('sync/status')
  @ApiOperation({ summary: 'Last directory sync runs (admin)' })
  status() {
    return this.adSync.status();
  }

  @Get('directory')
  @ApiOperation({ summary: 'Preview the directory listing without importing (admin)' })
  directory() {
    return this.adSync.preview();
  }
}
