import { User } from '#common/infrastructure/database/generated/prisma/client.js';
import { GetManyQueryType } from '#common/dto/request/get-many-query.js';

export abstract class UsersServiceContract {
  /** Canonical user by id (the JWT sub), with memberships attached. */
  abstract userGetById(id: string): Promise<(User & { namespaces: string[] }) | null>;

  /** Local user by exact username (login resolution step 1 — docs/03). */
  abstract userFindLocalByUsername(username: string): Promise<User | null>;

  /** Local user by username with the credential row included (login path). */
  abstract userFindLocalByUsernameWithCredential(
    username: string,
  ): Promise<(User & { localCredential: { passwordHash: string; failedAttempts: number; lockedUntil: Date | null } | null }) | null>;

  /** Get-or-create the canonical user for a verified AD identity. */
  abstract userEnsureCanonicalFromAd(identity: {
    externalId: string; // objectSid
    username: string;
    email?: string;
    displayName?: string;
  }): Promise<User>;

  /** Create the canonical local user (admin or trusted-client creation; docs/03). */
  abstract userCreateLocal(payload: {
    username: string;
    password: string;
    email?: string;
    displayName?: string;
    createdBy: string;
    namespaces?: string[];
    namespacesAssignedBy?: string;
  }): Promise<User>;

  /** Change a local password (permanent until the next change). */
  abstract userChangeLocalPassword(userId: string, newPassword: string): Promise<void>;

  /** Trusted-client password change: only local namespace members are reachable. */
  abstract userChangeLocalPasswordForNamespace(
    namespace: string,
    userId: string,
    newPassword: string,
  ): Promise<void>;

  /** Admin full-user edit (console only). */
  abstract userAdminUpdate(
    userId: string,
    payload: {
      username?: string;
      email?: string | null;
      displayName?: string | null;
      status?: 'active' | 'disabled';
      password?: string;
    },
    actor: string,
  ): Promise<User>;

  /** Failed-attempt bookkeeping for local lockout (docs/08). */
  abstract userRecordLocalFailure(username: string): Promise<'locked' | 'failed' | 'not-found'>;
  abstract userResetLocalFailures(userId: string): Promise<void>;

  /** Admin disable/enable — affects AD-sourced and local users alike. */
  abstract userSetStatus(userId: string, status: 'active' | 'disabled', actor: string): Promise<void>;

  /** Paginated list for the admin UI (optionally filtered by source/status).
   *  Each item carries its namespace memberships — the console evaluates
   *  login eligibility and role-assignment eligibility (each role draws
   *  from a single namespace the user must hold) from this list. */
  abstract userGetMany(query: GetManyQueryType<'User'> & {
    source?: 'ad' | 'local';
    status?: 'active' | 'disabled';
  }): Promise<{ items: Array<User & { namespaces: string[] }>; totalCount: number }>;
}
