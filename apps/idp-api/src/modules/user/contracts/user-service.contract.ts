import { User } from '#common/infrastructure/database/generated/prisma/client.js';

export abstract class UsersServiceContract {
  /** Canonical user by id (the JWT sub), with memberships attached. */
  abstract userGetById(id: string): Promise<(User & { namespaces: string[] }) | null>;

  /** Local user by exact username (login resolution step 1 — docs/03). */
  abstract userFindLocalByUsername(username: string): Promise<User | null>;

  /** Local user by username with the credential row included (login path). */
  abstract userFindLocalByUsernameWithCredential(
    username: string,
  ): Promise<(User & { localCredential: { passwordHash: string; mustChangePw: boolean; failedAttempts: number; lockedUntil: Date | null } | null }) | null>;

  /** Get-or-create the canonical user for a verified AD identity. */
  abstract userEnsureCanonicalFromAd(identity: {
    externalId: string; // objectSid
    username: string;
    email?: string;
    displayName?: string;
  }): Promise<User>;

  /** Create the canonical local user (admin-created; docs/03). */
  abstract userCreateLocal(payload: {
    username: string;
    password: string;
    email?: string;
    displayName?: string;
    createdBy: string;
  }): Promise<User>;

  /** Change local password (forced first-login change or admin reset). */
  abstract userChangeLocalPassword(userId: string, newPassword: string, mustChange: boolean): Promise<void>;

  /** Failed-attempt bookkeeping for local lockout (docs/08). */
  abstract userRecordLocalFailure(username: string): Promise<'locked' | 'failed' | 'not-found'>;
  abstract userResetLocalFailures(userId: string): Promise<void>;

  /** Admin disable/enable — affects AD-sourced and local users alike. */
  abstract userSetStatus(userId: string, status: 'active' | 'disabled', actor: string): Promise<void>;

  /** Paginated list for the admin UI (optionally filtered by source/status).
   *  Each item carries its namespace memberships — the console evaluates
   *  login eligibility and role-assignment eligibility (each role draws
   *  from a single namespace the user must hold) from this list. */
  abstract userGetMany(query: {
    page?: number;
    pageSize?: number;
    search?: string;
    source?: 'ad' | 'local';
    status?: 'active' | 'disabled';
  }): Promise<{ items: Array<User & { namespaces: string[] }>; totalCount: number }>;
}
