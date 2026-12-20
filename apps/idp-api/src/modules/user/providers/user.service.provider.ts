import { Injectable } from '@nestjs/common';
import { UsersServiceContract } from '../contracts/user-service.contract.js';
import { UsersService } from '../services/user.service.js';

/** The contract binds to the concrete service directly (same module; docs/07). */
@Injectable()
export class UsersProvider extends UsersServiceContract {
  constructor(private readonly usersService: UsersService) {
    super();
  }

  userGetById(id: string) {
    return this.usersService.userGetById(id);
  }

  userFindLocalByUsername(username: string) {
    return this.usersService.userFindLocalByUsername(username);
  }

  userFindLocalByUsernameWithCredential(username: string) {
    return this.usersService.userFindLocalByUsernameWithCredential(username);
  }

  userEnsureCanonicalFromAd(identity: Parameters<UsersService['userEnsureCanonicalFromAd']>[0]) {
    return this.usersService.userEnsureCanonicalFromAd(identity);
  }

  userCreateLocal(payload: Parameters<UsersService['userCreateLocal']>[0]) {
    return this.usersService.userCreateLocal(payload);
  }

  userChangeLocalPassword(userId: string, newPassword: string) {
    return this.usersService.userChangeLocalPassword(userId, newPassword);
  }

  userChangeLocalPasswordForNamespace(namespace: string, userId: string, newPassword: string) {
    return this.usersService.userChangeLocalPasswordForNamespace(namespace, userId, newPassword);
  }

  userAdminUpdate(
    userId: string,
    payload: Parameters<UsersService['userAdminUpdate']>[1],
    actor: string,
  ) {
    return this.usersService.userAdminUpdate(userId, payload, actor);
  }

  userRecordLocalFailure(username: string) {
    return this.usersService.userRecordLocalFailure(username);
  }

  userResetLocalFailures(userId: string) {
    return this.usersService.userResetLocalFailures(userId);
  }

  userSetStatus(userId: string, status: 'active' | 'disabled', actor: string) {
    return this.usersService.userSetStatus(userId, status, actor);
  }

  userGetMany(query: Parameters<UsersService['userGetMany']>[0]) {
    return this.usersService.userGetMany(query);
  }
}
