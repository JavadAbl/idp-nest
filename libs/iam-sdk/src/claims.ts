/**
 * Claims matching on dot boundaries — the single source of truth (docs/04).
 *
 * This is a BYTE-FOR-BYTE MIRROR of the IdP's `src/common/utils/claims.ts`.
 * NEVER use startsWith(): 'inventory' must not match 'inventory2'.
 * If you change matching semantics here, change them there too (and vice
 * versa) — the IdP embeds grants in tokens with the same rules services
 * use to enforce them.
 */
export function hasClaim(granted: string[], required: string): boolean {
  const parts = required.split('.'); // ['inventory','products','delete']
  for (let depth = parts.length; depth >= 1; depth--) {
    if (granted.includes(parts.slice(0, depth).join('.'))) return true;
  }
  return false; // checks 'inventory', then 'inventory.products', then the exact action
}

/** Is `claimKey` a valid catalog key (service.controller.action | service.controller)? */
export function isValidClaimKey(key: string): boolean {
  return /^[a-z0-9][a-z0-9_-]*(\.[a-z0-9][a-z0-9_-]*){1,2}$/.test(key);
}
