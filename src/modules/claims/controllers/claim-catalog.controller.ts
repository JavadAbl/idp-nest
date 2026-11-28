import { Controller, Get, Post, Body, HttpCode, HttpStatus } from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { ClaimsServiceContract } from '../contracts/claims-service.contract.js';
import { isValidClaimKey } from '#common/utils/claims.js';
import { UseGuards } from '@nestjs/common';
import { AdminGuard, ADMIN_CLAIMS } from '#common/guards/admin.guard.js';
import { RequireAdminClaim } from '#common/guards/require-admin-claim.decorator.js';

/**
 * Admin claims surface (docs/04). Phase 2 adds the idp.admin.* guard; in
 * Phase 1 these are protected by network position / bootstrap token.
 */
@ApiTags('Claims')
@UseGuards(AdminGuard)
@RequireAdminClaim(ADMIN_CLAIMS.claims)
@Controller('claims')
export class ClaimCatalogController {
  constructor(private readonly claimsService: ClaimsServiceContract) {}

  @Get('catalog')
  @ApiOperation({ summary: 'Catalog tree: service → controller → actions' })
  claimCatalogGetTree() {
    return this.claimsService.claimCatalogGetTree();
  }

  @Post('catalog')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Upsert catalog entries (broker consumer / seed)' })
  async claimCatalogUpsert(@Body() body: { entries: Array<{ key: string; title?: string }> }): Promise<void> {
    for (const entry of body.entries) {
      if (!isValidClaimKey(entry.key)) throw new Error(`invalid claim key '${entry.key}'`);
    }
    await this.claimsService.claimCatalogUpsert(body.entries);
  }
}
