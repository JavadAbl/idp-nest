export abstract class ClaimsServiceContract {
  /** Claims (raw grants filtered to the namespace) for a user's JWT — docs/04. */
  abstract claimsGetForUser(userId: string, namespace: string): Promise<string[]>;

  /** All raw grants of a user (admin effective-permissions view). */
  abstract claimsListForUser(userId: string): Promise<string[]>;

  /** Grant / revoke (admin). Validates against the catalog tree. */
  abstract claimGrant(userId: string, claimKey: string, grantedBy: string, reason?: string): Promise<void>;
  abstract claimRevoke(userId: string, claimKey: string): Promise<void>;

  /**
   * Grant one claim to many users at once (admin bulk action, e.g. after a
   * directory import). The key is validated once; per-user failures are
   * returned in `skipped` instead of aborting the batch.
   */
  abstract claimsBulkGrant(
    userIds: string[],
    claimKey: string,
    grantedBy: string,
    reason?: string,
  ): Promise<{ granted: number; skipped: Array<{ userId: string; reason: string }> }>;

  /** Full catalog tree for the admin UI. */
  abstract claimCatalogGetTree(): Promise<
    Array<{ service: string; controllers: Array<{ controller: string; actions: string[] }> }>
  >;

  /** Catalog upsert (Phase 2: broker consumer calls this; seed uses it too). */
  abstract claimCatalogUpsert(entries: Array<{ key: string; title?: string }>): Promise<void>;

  /**
   * Broker catalog sync (docs/04 Event A): entries from a service's
   * iam.claims.catalog.sync. New keys land status='pending' (admin approval
   * workflow — broker rule 3); existing keys refresh title/syncedAt only.
   */
  abstract claimsCatalogSync(
    service: string,
    entries: Array<{ key: string; title?: string }>,
  ): Promise<{ created: number; refreshed: number }>;

  /**
   * Broker runtime binding (docs/04 Event B): a service grants claims inside
   * its OWN namespace to a user (business-driven, e.g. "promoted to manager").
   * grantedBy is recorded as 'svc:<service>' for provenance.
   */
  abstract claimsBrokerGrant(
    service: string,
    sub: string,
    claimKeys: string[],
    grantedBy: string,
    reason?: string,
  ): Promise<void>;

  /**
   * Admin approval workflow (docs/04 broker rule 3): pending entries from
   * broker catalog sync land here until an admin approves them. Only
   * approved entries appear in the tree / are grantable.
   */
  abstract claimCatalogListPending(): Promise<
    Array<{ key: string; service: string; controller: string; action: string; title: string | null; syncedAt: Date }>
  >;
  abstract claimCatalogSetStatus(
    key: string,
    status: 'approved' | 'retired',
    approvedBy: string,
  ): Promise<void>;
}
