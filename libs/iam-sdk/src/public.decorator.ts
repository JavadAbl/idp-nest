import { SetMetadata } from '@nestjs/common';

/** Metadata key marking a route as public (skipped by a global IamGuard). */
export const PUBLIC_ROUTE_META = 'iam-sdk:public-route';

/**
 * Mark a route as public — a GLOBAL IamGuard skips it. Use for the login
 * redirect / OIDC callback / health endpoints of client services:
 *
 *   @Public()
 *   @Get('login')
 *   login() { … }
 *
 * (Controller-level @UseGuards(IamGuard) setups don't need this — just
 * don't decorate the public routes' controller.)
 */
export const Public = () => SetMetadata(PUBLIC_ROUTE_META, true);
