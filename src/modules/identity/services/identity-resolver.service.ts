import { Injectable, UnauthorizedException } from '@nestjs/common';
import { UsersServiceContract } from '#modules/user/contracts/user-service.contract.js';
import { AdIdentitySource } from '../providers/ad-identity-source.provider.js';
import { LocalIdentitySource } from '../providers/local-identity-source.provider.js';
import { User } from '#common/infrastructure/database/generated/prisma/client.js';

export interface ResolvedLogin {
  user: User;
  mustChangePassword: boolean;
}

/**
 * Local-first lookup, AD fallback (docs/03). AD is only tried when the username
 * is NOT a known local user — typo'd local passwords must never become failed
 * AD binds (lockout counter pollution; docs/08).
 */
@Injectable()
export class IdentityResolverService {
  constructor(
    private readonly localSource: LocalIdentitySource,
    private readonly adSource: AdIdentitySource,
    private readonly usersService: UsersServiceContract,
  ) {}

  async authenticate(username: string, password: string): Promise<ResolvedLogin> {
    const trimmed = username.trim();

    // 1) Local user? Verify here.
    const localUser = await this.usersService.userFindLocalByUsernameWithCredential(trimmed);
    if (localUser) {
      const identity = await this.localSource.authenticate(trimmed, password);
      if (!identity) {
        throw new UnauthorizedException('invalid credentials');
      }
      return {
        user: localUser,
        mustChangePassword: localUser.localCredential?.mustChangePw ?? false,
      };
    }

    // 2) Unknown locally → AD bind.
    const adIdentity = await this.adSource.authenticate(trimmed, password);
    if (!adIdentity) {
      throw new UnauthorizedException('invalid credentials');
    }

    // 3) Get-or-create the canonical user keyed by objectSid.
    const user = await this.usersService.userEnsureCanonicalFromAd(adIdentity);
    if (user.status !== 'active') {
      throw new UnauthorizedException('account disabled');
    }

    return { user, mustChangePassword: false };
  }
}
