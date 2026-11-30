import { Controller, Get, Post, Body, Param, HttpCode, HttpStatus } from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { ClaimsServiceContract } from '../contracts/claims-service.contract.js';
import { isValidClaimKey } from '#common/utils/claims.js';
import { UseGuards } from '@nestjs/common';
import { AdminGuard, ADMIN_CLAIMS } from '#common/guards/admin.guard.js';
import { RequireAdminClaim } from '#common/guards/require-admin-claim.decorator.js';
import type { Request } from 'express';
import { Req, BadRequestException } from '@nestjs/common';
import { mapClaimErrors } from './claim-errors.js';

/**
 * Admin claims surface (docs/04): catalog tree + the approval workflow for
 * broker-synced entries (pending → approve / retire).
 */
@ApiTags('Claims')
@UseGuards(AdminGuard)
@RequireAdminClaim(ADMIN_CLAIMS.claims)
@Controller('claims')
export class ClaimCatalogController {
  constructor(private readonly claimsService: ClaimsServiceContract) {}

  @Get('catalog')
  @ApiOperation({ summary: 'Catalog tree: service → controller → actions (approved only)' })
  claimCatalogGetTree() {
    return this.claimsService.claimCatalogGetTree();
  }

  @Get('catalog/pending')
  @ApiOperation({ summary: 'Pending broker-synced entries awaiting approval' })
  claimCatalogListPending() {
    return this.claimsService.claimCatalogListPending();
  }

  @Post('catalog')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Upsert catalog entries (broker consumer / seed)' })
  async claimCatalogUpsert(@Body() body: { entries: Array<{ key: string; title?: string }> }): Promise<void> {
    if (!Array.isArray(body?.entries)) {
      throw new BadRequestException('body must be { entries: [{ key, title? }] }');
    }
    for (const entry of body.entries) {
      if (!isValidClaimKey(entry.key)) {
        throw new BadRequestException(
          `invalid claim key '${entry.key}' — expected service[.controller[.action]], 2-3 lowercase dot-separated segments`,
        );
      }
    }
    await mapClaimErrors(() => this.claimsService.claimCatalogUpsert(body.entries));
  }

  @Post('catalog/:key/approve')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Approve a pending catalog entry' })
  async claimCatalogApprove(@Param('key') key: string, @Req() req: Request & { admin?: { sub: string } }) {
    await mapClaimErrors(() => this.claimsService.claimCatalogSetStatus(key, 'approved', req.admin?.sub ?? 'admin'));
  }

  @Post('catalog/:key/retire')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Retire a catalog entry (reject pending / hide approved)' })
  async claimCatalogRetire(@Param('key') key: string, @Req() req: Request & { admin?: { sub: string } }) {
    await mapClaimErrors(() => this.claimsService.claimCatalogSetStatus(key, 'retired', req.admin?.sub ?? 'admin'));
  }
}
