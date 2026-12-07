import { Module } from '@nestjs/common';
import { ScopeController } from './controllers/scope.controller.js';
import { ScopesService } from './services/scope.service.js';

@Module({
  imports: [],
  controllers: [ScopeController],
  providers: [ScopesService],
})
export class ScopeModule {}
