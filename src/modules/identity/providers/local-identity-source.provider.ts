import { Injectable } from '@nestjs/common';
import { IdentitySourceContract, IdentitySourceResult } from '../contracts/identity-source.contract.js';
import { UsersServiceContract } from '#modules/user/contracts/user-service.contract.js';
import { verifyPassword } from '#common/utils/password.js';

/**
 * Local identity source — argon2id credentials in LocalCredential (docs/03).
 * Enforces the same lockout semantics as AD (docs/08: mirrored counters).
 * Throws on infrastructure errors; returns null on wrong password / locked.
 */
@Injectable()
export class LocalIdentitySource extends IdentitySourceContract {
  readonly source = 'local' as const;

  constructor(private readonly usersService: UsersServiceContract) {
    super();
  }

  async authenticate(username: string, password: string): Promise<IdentitySourceResult | null> {
    const user = await this.usersService.userFindLocalByUsernameWithCredential(username);
    if (!user) return null;

    if (user.status !== 'active') return null;

    const cred = user.localCredential;
    if (!cred) return null; // AD-sourced user — not authenticatable here

    if (cred.lockedUntil && cred.lockedUntil > new Date()) return null; // locked

    const ok = await verifyPassword(cred.passwordHash, password);
    if (!ok) {
      await this.usersService.userRecordLocalFailure(username);
      return null;
    }

    if (cred.failedAttempts > 0 || cred.lockedUntil) {
      await this.usersService.userResetLocalFailures(user.id);
    }

    return {
      externalId: user.id,
      username: user.username,
      email: user.email ?? undefined,
      displayName: user.displayName ?? undefined,
    };
  }
}
