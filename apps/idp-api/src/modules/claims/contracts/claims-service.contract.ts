export abstract class ClaimsServiceContract {
  /**
   * Claims (raw grants filtered to the allowed namespaces) for a user's JWT —
   * docs/04. The default allowed set is the token's resource namespace;
   * every requestedScope the client is ASSIGNED widens it with that scope's
   * services (docs/06, M:N assignments — the namespaces UNION across all
   * requested scopes). The client's own namespace always travels.
   */
  abstract claimsGetForUser(
    userId: string,
    namespace: string,
    clientId?: string,
    requestedScopes?: string[],
  ): Promise<string[]>;

  /** Service namespaces a token for `namespace` from `clientId` may carry:
   * the resource namespace ∪ the services of every requested ASSIGNED scope.
   * Exposed for the OIDC layer (advertising a resource server's scopes). */
  abstract allowedNamespacesFor(namespace: string, clientId: string, requestedScopes: string[]): Promise<Set<string>>;

  /** Direct user grants only. Roles and group rules have separate owners. */
  abstract claimsListForUser(userId: string): Promise<string[]>;

  /** All raw claim contributions with their independent source identities. */
  abstract claimsGetSourcesForUser(userId: string): Promise<ClaimSourceContribution[]>;

  /** Replace one namespace's complete direct-grant pattern atomically. */
  abstract claimsSetDirectForUser(
    userId: string,
    namespace: string,
    claimKeys: unknown,
    grantedBy: string,
    expectedClaims?: unknown,
    reason?: string,
  ): Promise<ClaimPatternReplaceResult>;

  /** Full catalog tree for the admin UI (approved entries, with provenance). */
  abstract claimCatalogGetTree(): Promise<
    Array<{
      service: string;
      controllers: Array<{
        controller: string;
        actions: Array<{ action: string; source: string; title: string | null }>;
      }>;
    }>
  >;

  /**
   * Catalog upsert (admin console / seed). Registration makes a claim
   * grantable — including re-opening an entry that was retired.
   */
  abstract claimCatalogUpsert(
    entries: Array<{ key: string; title?: string }>,
    registeredBy?: string,
  ): Promise<void>;

  /**
   * Reconcile a client's declared catalog (docs/04 Event A). `entries` carry
   * keys already qualified by the consumer from the VERIFIED publisher
   * identity. New keys become grantable immediately (no approval step);
   * claims this client previously declared and no longer does are retired.
   */
  abstract claimsCatalogSync(
    service: string,
    entries: Array<{ key: string; title?: string }>,
  ): Promise<{ created: number; refreshed: number; reopened: number; retired: number }>;

  /**
   * Retire / un-retire a catalog entry. Retiring is the only status change
   * an admin makes: entries are grantable on arrival, so there is nothing to
   * approve.
   */
  abstract claimCatalogSetStatus(
    key: string,
    status: 'approved' | 'retired',
    actor: string,
  ): Promise<void>;

  /**
   * Publish iam.user.claims.updated for a user (the same fan-out every
   * grant/revoke triggers). Public so the /svc surface can offer an explicit
   * "flush this user's cached profile" action to clients.
   */
  abstract claimsNotify(userId: string): Promise<void>;

  /**
   * A TRUSTED client sets its related user's claims directly (docs/06).
   * Replace-exact semantics: the caller's list IS the user's claim set in
   * the client's namespace afterwards — added, removed, untouched.
   *
   * Guardrails (enforced here, not at the controller, so no future caller
   * can bypass them):
   * - only the client's OWN namespace keys (cross-namespace keys rejected);
   * - the user must hold that namespace membership (related users only);
   * - every key must be in the approved catalog (no free-form claims);
   * - the user must be active.
   *
   * Provenance is 'svc:<clientId>' — the console remains the only writer of
   * namespace memberships; this path never touches memberships or other
   * namespaces' grants.
   */
  abstract claimsSetByClient(
    clientId: string,
    namespace: string,
    userId: string,
    claimKeys: unknown,
    expectedClaims?: unknown,
  ): Promise<ClaimPatternReplaceResult>;
}

export interface ClaimSourceContribution {
  claimKey: string;
  sourceType: 'direct' | 'role' | 'group-claim' | 'group-role';
  sourceId: string;
  sourceName: string;
  grantedBy: string;
  reason: string | null;
  createdAt: Date;
}

export interface ClaimPatternReplaceResult {
  namespace: string;
  claims: string[];
  added: string[];
  removed: string[];
  kept: string[];
}
