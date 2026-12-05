import { Controller, Get, UseGuards } from '@nestjs/common';
import { IamGuard, RequireClaim } from '@idp/iam-sdk';

/**
 * Team surface — claims-gated reads only.
 *
 * This controller used to demonstrate Event B ("promoted to team lead" →
 * publish iam.user.claims.granted). That event is now denied by policy:
 * services declare which claims EXIST (catalog sync), and the admin console
 * is the only writer of who HOLDS them. A business event like a promotion
 * therefore ends at "tell a human" — the console (or an AD group rule) is
 * what grants `inventory.reports.view`.
 */
@Controller('team')
@UseGuards(IamGuard)
export class TeamController {
  @Get('roster')
  @RequireClaim('team/roster', 'View team roster')
  roster() {
    return [{ sub: 'jane', role: 'member' }, { sub: 'john', role: 'member' }];
  }
}
