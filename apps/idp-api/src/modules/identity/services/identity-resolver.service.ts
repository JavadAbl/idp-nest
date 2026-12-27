import { Injectable, UnauthorizedException } from '@nestjs/common';
import { AdGroupService } from '#modules/security/services/ad-group.service.js';
import { UsersServiceContract } from '#modules/user/contracts/user-service.contract.js';
import { AdIdentitySource } from '../providers/ad-identity-source.provider.js';
import { LocalIdentitySource } from '../providers/local-identity-source.provider.js';
import { User } from '#common/infrastructure/database/generated/prisma/client.js';

export interface ResolvedLogin {
  user: User;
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
    private readonly groupClaims: AdGroupService,
  ) {}

  async authenticate(username: string, password: string): Promise<ResolvedLogin> {
    const trimmed = username.trim();

    // 1) Local user? Verify here. NB: the lookup returns ANY user by name —
    // only treat it as local when a credential row exists, or AD users
    // (localCredential: null) would be locked out of the AD path forever.
    const localUser = await this.usersService.userFindLocalByUsernameWithCredential(trimmed);
    if (localUser?.localCredential) {
      const identity = await this.localSource.authenticate(trimmed, password);
      if (!identity) {
        throw new UnauthorizedException('invalid credentials');
      }
      if (localUser.status !== 'active') {
        throw new UnauthorizedException('account disabled');
      }
      // Local accounts can belong to manual local groups (docs/03): reconcile
      // their group-derived namespaces/roles/claims at every local login.
      await this.groupClaims.reapplyUserGroups(localUser.id, localUser.username);
      return {
        user: localUser,
      };
    }

    // 2) Unknown locally → AD bind.
    const adIdentity = await this.adSource.authenticate(trimmed, password);
    if (!adIdentity) {
      throw new UnauthorizedException('invalid credentials');
    }

    // 3) Get-or-create the canonical user keyed by objectSid.
    const user = await this.usersService.userEnsureCanonicalFromAd(adIdentity);
    // Two independent gates: `status` is the admin's intent in the IdP,
    // `adEnabled` is the directory's state as of the last sync (docs/03). A
    // successful bind normally proves the account is enabled, but an account
    // disabled between syncs — or one the admin disabled — must not get in.
    if (user.status !== 'active' || !user.adEnabled) {
      throw new UnauthorizedException('account disabled');
    }

    // 4) Directory-driven authorization: record AD group membership and apply
    // configured AD group namespaces/roles/claims (docs/03). Group-derived
    // rows carry provenance 'group-rule' — admin assignments are untouched.
    await this.groupClaims.applyGroupsForUser(user.id, user.username, adIdentity.groups ?? []);

    return { user };
  }
}
