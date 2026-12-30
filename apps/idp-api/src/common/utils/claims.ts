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

/** An approved catalog leaf (one action of one controller of one service). */
export interface ClaimCatalogLeaf {
  service: string;
  controller: string;
  action: string;
}

/**
 * Collapse a user's RAW grant keys into the minimal equivalent claim set for a
 * token (docs/04):
 *
 * - all approved actions of a controller covered → `service.controller`
 * - all approved controllers of a service covered → `service`
 * - anything incomplete stays as its granted keys (never invents coverage)
 *
 * Completeness is judged against the APPROVED catalog (`catalog`): retired
 * entries do not count, so a service/controller is never collapsed because a
 * retired action was granted. Raw keys that match no approved catalog node
 * (legacy/retired keys) pass through untouched. Every collapsed wildcard
 * lowers to the same dot-boundary coverage via hasClaim, and additionally
 * covers actions deployed later (docs/04 "covers future actions too").
 */
export function reduceClaims(keys: string[], catalog: ClaimCatalogLeaf[]): string[] {
  const unique = [...new Set(keys)].sort();
  if (unique.length === 0) return [];

  // approved catalog leaves grouped service → controller → actions
  const catalogByService = new Map<string, Map<string, Set<string>>>();
  for (const leaf of catalog) {
    let controllers = catalogByService.get(leaf.service);
    if (!controllers) {
      controllers = new Map();
      catalogByService.set(leaf.service, controllers);
    }
    let actions = controllers.get(leaf.controller);
    if (!actions) {
      actions = new Set();
      controllers.set(leaf.controller, actions);
    }
    actions.add(leaf.action);
  }

  // raw keys grouped by service (the first segment)
  const byService = new Map<string, string[]>();
  for (const key of unique) {
    const service = key.split('.')[0]!;
    const list = byService.get(service) ?? [];
    list.push(key);
    byService.set(service, list);
  }

  const out = new Set<string>();
  for (const [service, serviceKeys] of byService) {
    // an explicit service root already subsumes every descendant
    if (serviceKeys.includes(service)) {
      out.add(service);
      continue;
    }

    const controllers = catalogByService.get(service);
    if (!controllers || controllers.size === 0) {
      // no approved catalog under this service: nothing can be collapsed
      for (const key of serviceKeys) out.add(key);
      continue;
    }

    // which approved controllers are fully covered by the effective keys?
    const completeControllers = new Set<string>();
    for (const [controller, actions] of controllers) {
      let complete = true;
      for (const action of actions) {
        if (!hasClaim(serviceKeys, `${service}.${controller}.${action}`)) {
          complete = false;
          break;
        }
      }
      if (complete) completeControllers.add(controller);
    }

    if (completeControllers.size === controllers.size) {
      // every approved controller is complete → the whole service is covered
      out.add(service);
      continue;
    }

    // partial service: complete controllers become wildcards, the rest stay raw
    for (const controller of completeControllers) out.add(`${service}.${controller}`);
    for (const key of serviceKeys) {
      const controller = key.split('.')[1];
      if (controller !== undefined && completeControllers.has(controller)) continue; // subsumed
      out.add(key);
    }
  }

  // drop any key a shorter emitted ancestor already subsumes (dot boundary)
  const sorted = [...out].sort();
  return sorted.filter(
    (key) => !sorted.some((other) => other !== key && key.startsWith(`${other}.`)),
  );
}
