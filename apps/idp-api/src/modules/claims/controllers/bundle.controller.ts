import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { AdminGuard, ADMIN_CLAIMS } from '#common/guards/admin.guard.js';
import { RequireAdminClaim } from '#common/guards/require-admin-claim.decorator.js';
import { BundleService } from '../services/bundle.service.js';
import { mapClaimErrors } from './claim-errors.js';

/**
 * Claim bundles (docs/04): named reusable claim collections. The admin
 * defines a bundle once ('hr-editor' → hr.employees.list + update), then
 * assigns it to many users instead of granting each claim per user. Routes
 * mirror the Scopes controller (a bundle is its user-side counterpart).
 */
@ApiTags('Claims')
@UseGuards(AdminGuard)
@RequireAdminClaim(ADMIN_CLAIMS.claims)
@Controller('bundles')
export class BundleController {
  constructor(private readonly bundles: BundleService) {}

  @Get()
  @ApiOperation({ summary: 'All claim bundles with claim sets and holder counts (admin)' })
  async list() {
    return mapClaimErrors(() => this.bundles.listBundles());
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create a bundle: name + claim keys, validated like direct grants' })
  async create(
    @Body() body: { name: string; claimKeys: string[]; description?: string },
  ) {
    return mapClaimErrors(() =>
      this.bundles.createBundle(
        body.name ?? '',
        body.claimKeys ?? [],
        'bootstrap-admin',
        body.description?.trim() || undefined,
      ),
    );
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Replace a bundle — name/description/claim set; re-propagates on next token' })
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: { name?: string; description?: string | null; claimKeys?: string[] },
  ) {
    return mapClaimErrors(() => this.bundles.updateBundle(id, body, 'bootstrap-admin'));
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a bundle — holders lose its keys (assignments cascade)' })
  async remove(@Param('id', ParseUUIDPipe) id: string) {
    return mapClaimErrors(() => this.bundles.deleteBundle(id));
  }

  // -- assignment (kept under the bundle, not users/:id — mirrors how
  //    Scopes uses its own root) -----------------------------------

  @Post(':id/assign')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Assign one bundle to many users; per-user failures reported, not thrown' })
  async assign(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: { userIds: string[]; reason?: string },
  ) {
    return mapClaimErrors(() =>
      this.bundles.assignBundle(id, body.userIds ?? [], 'bootstrap-admin', body.reason ?? 'admin console'),
    );
  }

  @Delete(':id/assign/:userId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: "Remove ONE user's assignment — direct grants are untouched" })
  async unassign(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('userId', ParseUUIDPipe) userId: string,
  ) {
    return mapClaimErrors(() => this.bundles.unassignBundle(id, userId));
  }

  // -- per-user bundle views (the console's user drawer) ----------

  @Get('users/:userId')
  @ApiOperation({ summary: "Bundles a user holds, with each bundle's claim keys" })
  async userBundles(@Param('userId', ParseUUIDPipe) userId: string) {
    return mapClaimErrors(() => this.bundles.bundlesForUser(userId));
  }
}
