import { Controller, Get, Post, Delete, Param, Body, HttpCode, HttpStatus } from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { ClaimsServiceContract } from '../contracts/claims-service.contract.js';
import { UseGuards } from '@nestjs/common';
import { AdminGuard, ADMIN_CLAIMS } from '#common/guards/admin.guard.js';
import { RequireAdminClaim } from '#common/guards/require-admin-claim.decorator.js';
import { mapClaimErrors } from './claim-errors.js';
import { EffectiveClaimsService } from '../services/effective-claims.service.js';
import { NotFoundException } from '@nestjs/common';

@ApiTags('Claims')
@UseGuards(AdminGuard)
@RequireAdminClaim(ADMIN_CLAIMS.claims)
@Controller('users/:userId/claims')
export class GrantController {
  constructor(
    private readonly claimsService: ClaimsServiceContract,
    private readonly effectiveClaims: EffectiveClaimsService,
  ) {}

  @Get()
  @ApiOperation({ summary: "Raw grants of a user (admin)" })
  claimsListForUser(@Param('userId') userId: string) {
    return this.claimsService.claimsListForUser(userId);
  }

  @Get('effective')
  @ApiOperation({
    summary:
      'Effective permissions of a user: grants + provenance (admin / AD group-rule / broker) + catalog status',
  })
  async getEffectiveClaims(@Param('userId') userId: string) {
    const view = await this.effectiveClaims.effectiveClaimsForUser(userId);
    if (!view.user) throw new NotFoundException(`unknown user '${userId}'`);
    return view;
  }

  @Post()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Grant a claim at any level: service | service.controller | full key' })
  async claimGrant(
    @Param('userId') userId: string,
    @Body() body: { claimKey: string; reason?: string },
  ): Promise<void> {
    await mapClaimErrors(() => this.claimsService.claimGrant(userId, body.claimKey, 'bootstrap-admin', body.reason));
  }

  @Delete(':claimKey')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Revoke a grant' })
  async claimRevoke(@Param('userId') userId: string, @Param('claimKey') claimKey: string): Promise<void> {
    // Unknown user → 404 (a revoke on a non-existent user is a dead reference,
    // not a server fault); unknown claim key on a real user is a no-op (idempotent).
    await mapClaimErrors(() => this.claimsService.claimRevoke(userId, claimKey));
  }
}
