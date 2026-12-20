import { Module } from '@nestjs/common';
import { ServiceApiController } from './controllers/service-api.controller.js';
import { ServiceAuthGuard } from '#common/guards/service-auth.guard.js';
import { ClaimsModule } from '#modules/claims/claims.module.js';
import { UserModule } from '#modules/user/user.module.js';

/**
 * The service-facing REST surface (docs/06), isolated in its own module:
 *
 * - HTTP Basic clientId:clientSecret (client_secret_basic pair), resolved by
 *   ServiceAuthGuard to the OidcClient row — `req.service` is the authority
 *   on the client's namespace (and its trusted flag).
 * - Read routes (users / catalog / user claims / roles) are open to every
 *   registered client.
 * - The claims WRITE route (trusted clients replacing their related users'
 *   claims) and the role WRITE routes (trusted clients creating / assigning
 *   roles in their own namespace) are gated on OidcClient.trusted, set only
 *   in the admin console.
 *
 * Kept separate from IdentityModule so the two swagger variants can include
 * it independently (public /docs shows only svc; /admin/docs shows all).
 */
@Module({
  imports: [ClaimsModule, UserModule],
  controllers: [ServiceApiController],
  providers: [ServiceAuthGuard],
})
export class SvcModule {}
