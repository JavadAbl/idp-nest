import { SetMetadata } from '@nestjs/common';

/** Metadata key under which the required claim travels to the guard. */
export const REQUIRE_CLAIM_META = 'iam-sdk:required-claim';

/**
 * Route-level claim requirement (docs/04 "Enforcement in services"):
 *
 *   @RequireClaim('inventory.products.delete')
 *   @Delete('products/:id')
 *   productsDelete(@Param('id') id: string) { ... }
 *
 * Matching is hasClaim() dot-boundary prefix semantics — a user granted
 * 'inventory' or 'inventory.products' passes. This decorator IS the catalog
 * entry: the SDK's catalog scanner reads it at bootstrap and publishes the
 * service's claim catalog to the IdP, so code and catalog can never drift.
 *
 * Optional `title` is the human label shown in the IdP admin tree.
 */
export const RequireClaim = (claim: string, title?: string) =>
  SetMetadata(REQUIRE_CLAIM_META, { claim, title });
