import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import { RequireClaim, IamGuard, type IamRequest } from '@idp/iam-sdk';

/**
 * Reporting surface — used by the e2e to demonstrate the claims lifecycle:
 * a user with 'inventory' passes export until the admin revokes it, after
 * which the SAME token 403s (claims are embedded at issue time) and only
 * a refresh (new token) reflects the change.
 */
@Controller('reports')
@UseGuards(IamGuard)
export class ReportsController {
  @Get('view')
  @RequireClaim('inventory.reports.view', 'View reports')
  view(@Req() req: IamRequest) {
    return { report: 'quarterly-summary', generatedFor: req.iam?.sub };
  }

  @Get('export')
  @RequireClaim('inventory.reports.export', 'Export reports')
  export() {
    return { report: 'quarterly-summary', format: 'csv', rows: 123 };
  }
}
