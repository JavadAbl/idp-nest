import { SetMetadata } from '@nestjs/common';

/** Metadata key under which the required claim travels to the guard. */
export const REQUIRE_CLAIM_META = 'iam-sdk:required-claim';

/**
 * Route-level claim requirement (docs/04 "Enforcement in services"):
 *
 *   @RequireClaim('products/delete')      // BARE: controller/action
 *   @Delete('products/:id')
 *   productsDelete(@Param('id') id: string) { ... }
 *
 * The value is the BARE form — `controller/action`, with NO service prefix.
 * This service does not know its own namespace; the IdP supplies it. The
 * namespace is derived once from the configured `resource`
 * (`<issuer>/rs/<namespace>`) and used in two places:
 *
 *   - enforcement: the guard qualifies the bare claim with that namespace
 *     before matching the token's claims (which are qualified);
 *   - publishing: the catalog scanner sends the bare claim to the IdP, which
 *     prefixes it and stores the qualified key.
 *
 * Matching is hasClaim() dot-boundary prefix semantics on the QUALIFIED key —
 * a user granted 'inventory' or 'inventory.products' passes for
 * 'products/delete' in the 'inventory' service. This decorator IS the catalog
 * entry: the scanner reads it at bootstrap, so code and catalog cannot drift.
 *
 * A value containing a dot or an extra slash is rejected at bootstrap.
 * Optional `title` is the human label shown in the IdP admin tree.
 */
export const RequireClaim = (claim: string, title?: string) =>
  SetMetadata(REQUIRE_CLAIM_META, { claim, title });
