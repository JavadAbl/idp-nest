export interface IdentitySourceResult {
  externalId: string; // AD objectSid | local user id
  username: string;
  email?: string;
  displayName?: string;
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
