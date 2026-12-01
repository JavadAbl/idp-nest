import { SetMetadata } from '@nestjs/common';
import { ADMIN_CLAIM_META } from './admin.guard.js';

/**
 * Mark a handler (or controller) with the admin claim it requires.
 *   @RequireAdminClaim(ADMIN_CLAIMS.users)
 * Matching uses hasClaim(): a token granted 'idp.admin' passes every
 * idp.admin.* route (dot-boundary prefix semantics, docs/04).
 */
export const RequireAdminClaim = (claim: string) => SetMetadata(ADMIN_CLAIM_META, claim);
