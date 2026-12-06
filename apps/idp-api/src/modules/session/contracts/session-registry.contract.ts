export abstract class SessionRegistryContract {
  abstract sessionUpsert(session: {
    id: string;
    userId: string;
    clientIds?: string[];
    ip?: string;
    userAgent?: string;
    expiresAt: Date;
  }): Promise<void>;

  abstract sessionTouch(sessionId: string, clientId: string): Promise<void>;

  /** Parsed from the JSON-string column — always a real array. */
  abstract sessionGetActive(userId?: string): Promise<
    Array<{
      id: string;
      userId: string;
      clientIds: string[];
      ip: string | null;
      userAgent: string | null;
      createdAt: Date;
      lastRefreshAt: Date;
      expiresAt: Date;
    }>
  >;

  /** Revoke one session or all sessions of a user; returns revoked session ids. */
  abstract sessionRevoke(sessionId: string, revokedBy: string): Promise<string[]>;
  abstract sessionRevokeAllForUser(userId: string, revokedBy: string): Promise<string[]>;

  /** Mark lapsed (`expiresAt <= now`) active rows `expired`; returns the count. */
  abstract sessionSweepExpired(): Promise<number>;
}
