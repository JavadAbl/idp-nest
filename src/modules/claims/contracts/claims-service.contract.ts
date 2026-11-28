export abstract class ClaimsServiceContract {
  /** Claims (raw grants filtered to the namespace) for a user's JWT — docs/04. */
  abstract claimsGetForUser(userId: string, namespace: string): Promise<string[]>;

  /** All raw grants of a user (admin effective-permissions view). */
  abstract claimsListForUser(userId: string): Promise<string[]>;

  /** Grant / revoke (admin). Validates against the catalog tree. */
  abstract claimGrant(userId: string, claimKey: string, grantedBy: string, reason?: string): Promise<void>;
  abstract claimRevoke(userId: string, claimKey: string): Promise<void>;

  /** Full catalog tree for the admin UI. */
  abstract claimCatalogGetTree(): Promise<
    Array<{ service: string; controllers: Array<{ controller: string; actions: string[] }> }>
  >;

  /** Catalog upsert (Phase 2: broker consumer calls this; seed uses it too). */
  abstract claimCatalogUpsert(entries: Array<{ key: string; title?: string }>): Promise<void>;
}
