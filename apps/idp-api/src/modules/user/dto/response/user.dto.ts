import { Exclude, Expose } from 'class-transformer';

@Exclude()
export class UserDto {
  @Expose()
  id: string;

  @Expose()
  source: string; // 'ad' | 'local'

  @Expose()
  externalId?: string; // AD objectSid (textual); null for local users

  @Expose()
  username: string;

  @Expose()
  email?: string;

  @Expose()
  displayName?: string;

  @Expose()
  status: string;

  /** AD state from the last directory sync (docs/03); always true for local users. */
  @Expose()
  adEnabled: boolean;

  @Expose()
  adSyncedAt?: Date;

  @Expose()
  createdAt: Date;

  /** Namespace memberships the user holds (docs/06): membership gates
   *  client login and claim grants, and role assignment requires the
   *  role's namespace — the console evaluates eligibility from this list
   *  instead of a per-user round-trip. */
  @Expose()
  namespaces: string[];

  /** Per-namespace membership status (docs/06): 'active' | 'disabled' keyed
   *  by namespace. A disabled namespace membership blocks login/claims for
   *  that namespace only; global status still overrides all of them. */
  @Expose()
  namespaceStatuses: Record<string, string>;
}
