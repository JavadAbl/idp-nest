/**
 * Claims matching on dot boundaries — the single source of truth (docs/04).
 * NEVER use startsWith(): 'inventory' must not match 'inventory2'.
 * This algorithm is normative and published in docs/14 §1.5; client services
 * implement it themselves, so a change here must be mirrored there.
 */
export function hasClaim(granted: string[], required: string): boolean {
  const parts = required.split('.'); // ['inventory','products','delete']
  for (let depth = parts.length; depth >= 1; depth--) {
    if (granted.includes(parts.slice(0, depth).join('.'))) return true;
  }
  return false; // checks 'inventory', then 'inventory.products', then the exact action
}

/** Is `claimKey` a valid CATALOG key (service.controller[.action])? */
export function isValidClaimKey(key: string): boolean {
  return /^[a-z0-9][a-z0-9_-]*(\.[a-z0-9][a-z0-9_-]*){1,2}$/.test(key);
}

/**
 * Is `claim` the BARE form a client publishes — `controller/action`?
 *
 * Clients do NOT know their namespace: they declare what they expose and the
 * IdP prefixes it with the service name taken from the verified client row.
 * Exactly one slash, no dots (a dotted string means someone tried to smuggle
 * a namespace in — rejected rather than silently reinterpreted).
 */
export function isValidBareClaim(claim: string): boolean {
  return /^[a-z0-9][a-z0-9_-]*\/[a-z0-9][a-z0-9_-]*$/.test(claim);
}

/**
 * Compose the qualified catalog key from a namespace + bare claim.
 * `qualifyClaim('inventory', 'products/delete')` → 'inventory.products.delete'.
 * The namespace is ALWAYS the server-side service name; callers must never
 * take it from the published payload.
 */
export function qualifyClaim(namespace: string, bare: string): string {
  return `${namespace}.${bare.replace('/', '.')}`;
}

/**
 * Is `claimKey` GRANTABLE? docs/04 allows three grant depths — `service`,
 * `service.controller`, `service.controller.action` — so this is one segment
 * wider than the catalog-key rule above.
 */
export function isValidGrantKey(key: string): boolean {
  return /^[a-z0-9][a-z0-9_-]*(\.[a-z0-9][a-z0-9_-]*){0,2}$/.test(key);
}

/** Split a grant key; returns null when malformed. 1 segment ⇒ service-level grant. */
export function parseClaimKey(key: string): { service: string; controller?: string; action?: string } | null {
  if (!isValidGrantKey(key)) return null;
  const [service, controller, action] = key.split('.');
  return { service, controller, action };
}
