export interface IdentitySourceResult {
  externalId: string; // AD objectSid | local user id
  username: string;
  email?: string;
  displayName?: string;
  groups?: string[];
}

/**
 * One account as returned by a full directory listing (docs/03 sync).
 * `enabled` is the directory's own state (AD ACCOUNTDISABLE), separate from
 * the IdP's `User.status`.
 */
export interface AdDirectoryUser {
  externalId: string; // objectSid, textual
  username: string; // sAMAccountName
  email?: string;
  displayName?: string;
  enabled: boolean;
  distinguishedName?: string;
  /** Direct AD group membership (memberOf DNs or names), same shape as login. */
  groups?: string[];
}

export const IDENTITY_SOURCE = 'IDENTITY_SOURCE' as const;

export type IdentitySourceName = 'ad' | 'local';

export abstract class IdentitySourceContract {
  abstract readonly source: IdentitySourceName;

  /**
   * Verify credentials at this source.
   * Returns the verified identity, or null on bad credentials.
   * Throws on infrastructure errors (AD unreachable etc.) — never on wrong password.
   */
  abstract authenticate(username: string, password: string): Promise<IdentitySourceResult | null>;
}
