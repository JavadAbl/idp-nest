import { Body, Controller, Get, HttpCode, HttpStatus, Param, Put, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { ClaimsServiceContract } from '../contracts/claims-service.contract.js';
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
  @ApiOperation({ summary: "Direct grants of a user (admin); role and group sources are separate" })
  claimsListForUser(@Param('userId') userId: string) {
    return this.claimsService.claimsListForUser(userId);
  }

  @Get('effective')
  @ApiOperation({
    summary: 'All direct, role, and group claim contributions with source identity and catalog status',
  })
  async getEffectiveClaims(@Param('userId') userId: string) {
    const view = await this.effectiveClaims.effectiveClaimsForUser(userId);
    if (!view.user) throw new NotFoundException(`unknown user '${userId}'`);
    return view;
  }

  @Put('direct/:namespace')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Replace the complete direct grant pattern for one user namespace' })
  async setDirectClaims(
    @Param('userId') userId: string,
    @Param('namespace') namespace: string,
    @Body() body: { claimKeys?: unknown; expectedClaims?: unknown; reason?: string },
  ) {
    return mapClaimErrors(() =>
      this.claimsService.claimsSetDirectForUser(
        userId,
        namespace,
        body?.claimKeys,
        'bootstrap-admin',
        body?.expectedClaims,
        body?.reason ?? 'admin console direct grants',
      ),
    );
  }
}
