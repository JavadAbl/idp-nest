import { ConfigService } from '@nestjs/config';
import { Injectable, Scope } from '@nestjs/common';
import { PrismaMssql } from '@prisma/adapter-mssql';
import { PrismaClient } from './generated/prisma/client.js';
import { DatabaseConfigs } from '#common/config/configs/database.config.js';
import { Configs } from '#common/config/config.type.js';

@Injectable({ scope: Scope.DEFAULT })
export class PrismaProvider extends PrismaClient {
  constructor(configService: ConfigService<Configs>) {
    const config = configService.getOrThrow<DatabaseConfigs>('database');

    const adapter = new PrismaMssql(config.DATABASE_URL);

    super({ adapter });
  }
}
