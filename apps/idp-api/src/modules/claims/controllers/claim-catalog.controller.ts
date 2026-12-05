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
 * Admin claims surface (docs/04): the catalog tree plus manual registration
 * and retirement.
 *
 * There is NO approval workflow: a claim being in the catalog only makes it
 * GRANTABLE — the access decision is the admin's grant in the console. New
 * claims arrive automatically when a client pushes its catalog on the broker
 * (the IdP composes the service prefix), or by hand via POST /claims/catalog.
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

  @Post('catalog')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Register catalog entries by hand (admin)' })
  async claimCatalogUpsert(
    @Body() body: { entries: Array<{ key: string; title?: string }> },
    @Req() req: Request & { admin?: { sub: string } },
  ): Promise<void> {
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
    await mapClaimErrors(() =>
      this.claimsService.claimCatalogUpsert(body.entries, req.admin?.sub ?? 'admin'),
    );
  }

  @Post('catalog/:key/retire')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Retire a catalog entry (hide it / stop grants)' })
  async claimCatalogRetire(@Param('key') key: string, @Req() req: Request & { admin?: { sub: string } }) {
    await mapClaimErrors(() =>
      this.claimsService.claimCatalogSetStatus(key, 'retired', req.admin?.sub ?? 'admin'),
    );
  }
}
