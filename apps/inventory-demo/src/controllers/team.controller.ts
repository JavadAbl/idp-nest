import { Body, Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import { IamBrokerService, IamGuard, RequireClaim, type IamRequest } from '@idp/iam-sdk';

/**
 * Event B in action (docs/04): a business event INSIDE this service —
 * "jane got promoted to team lead" — publishes iam.user.claims.granted.
 * The IdP verifies our signature, applies the grant (provenance
 * 'svc:inventory'), and the user's NEXT token carries the new claims.
 * The IdP also fans out iam.user.claims.updated so other services flush
 * their profile caches.
 */
@Controller('team')
@UseGuards(IamGuard)
export class TeamController {
  constructor(private readonly broker: IamBrokerService) {}

  @Post('promote')
  @RequireClaim('inventory.team.promote', 'Promote team members')
  async promote(
    @Req() req: IamRequest,
    @Body() body: { sub: string; reason?: string },
  ) {
    await this.broker.publishClaimsGranted({
      user: { sub: body.sub },
      claims: ['inventory.reports.view'],
      grantedBy: req.iam?.sub ?? 'unknown',
      reason: body.reason ?? 'promoted to team lead',
    });
    return { promoted: body.sub, claim: 'inventory.reports.view' };
  }

  @Get('roster')
  @RequireClaim('inventory.team.promote', 'Promote team members')
  roster() {
    return [{ sub: 'jane', role: 'member' }, { sub: 'john', role: 'member' }];
  }
}
