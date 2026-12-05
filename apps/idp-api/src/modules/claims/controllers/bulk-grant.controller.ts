import { Body, Controller, HttpCode, HttpStatus, Post, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ClaimsServiceContract } from '../contracts/claims-service.contract.js';
import { AdminGuard, ADMIN_CLAIMS } from '#common/guards/admin.guard.js';
import { RequireAdminClaim } from '#common/guards/require-admin-claim.decorator.js';
import { mapClaimErrors } from './claim-errors.js';

/**
 * Bulk grant (docs/03 directory import): an admin selects N imported users
 * and grants one claim — typically a service or controller node — without
 * repeating the per-user drawer. Route lives outside `users/:userId/claims`
 * so it cannot be shadowed by that param route.
 */
@ApiTags('Claims')
@UseGuards(AdminGuard)
@RequireAdminClaim(ADMIN_CLAIMS.claims)
@Controller('users/bulk-claims')
export class BulkGrantController {
  constructor(private readonly claimsService: ClaimsServiceContract) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Grant one claim to many users at once (admin)' })
  async bulkGrant(@Body() body: { userIds: string[]; claimKey: string; reason?: string }) {
    return mapClaimErrors(() =>
      this.claimsService.claimsBulkGrant(
        body.userIds ?? [],
        body.claimKey ?? '',
        'bootstrap-admin',
        body.reason ?? 'admin console bulk grant',
      ),
    );
  }
}
