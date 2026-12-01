import { AppConfigs } from './configs/app.config.js';
import { BrokerConfigs } from './configs/broker.config.js';
import { DatabaseConfigs } from './configs/database.config.js';
import { LoggerConfigs } from './configs/logger.config.js';
import { OidcConfigs } from './configs/oidc.config.js';
import { RedisConfigs } from './configs/redis.config.js';
import { LdapConfigs } from './configs/ldap.config.js';

export type Configs = {
  app: AppConfigs;
  broker: BrokerConfigs;
  database: DatabaseConfigs;
  logger: LoggerConfigs;
  oidc: OidcConfigs;
  redis: RedisConfigs;
  ldap: LdapConfigs;
};
