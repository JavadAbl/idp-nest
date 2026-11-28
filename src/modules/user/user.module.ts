import { Module } from '@nestjs/common';
import { UserController } from './controllers/user.controller.js';
import { UsersService } from './services/user.service.js';
import { UserRepository } from './repositories/user.repository.js';
import { UsersServiceContract } from './contracts/user-service.contract.js';
import { UsersProvider } from './providers/user.service.provider.js';

@Module({
  imports: [],
  controllers: [UserController],
  providers: [UsersService, UserRepository, { provide: UsersServiceContract, useClass: UsersProvider }],
  exports: [UsersServiceContract],
})
export class UserModule {}
