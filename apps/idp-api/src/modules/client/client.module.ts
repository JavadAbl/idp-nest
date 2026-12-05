import { Module } from '@nestjs/common';
import { ClientController } from './controllers/client.controller.js';
import { ClientsService } from './services/client.service.js';
import { ClientRepository } from './repositories/client.repository.js';

@Module({
  imports: [],
  controllers: [ClientController],
  providers: [ClientsService, ClientRepository],
})
export class ClientModule {}
