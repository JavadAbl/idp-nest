import process from 'node:process';
import { ConfigType, registerAs } from '@nestjs/config';
import Joi from 'joi';

export const brokerConfigValidationSchema = {
  // Optional: RabbitMQ URL. When absent, the memory driver is used (dev/test).
  BROKER_URL: Joi.string().uri().optional(),
  // HMAC key the IdP uses to SIGN its outbound events (iam.session.revoked, …).
  // Required when the AMQP driver is active; dev fallback derived below.
  BROKER_IDP_KEY: Joi.string().min(32).optional(),
};

export const brokerConfig = registerAs('broker', () => ({
  url: process.env.BROKER_URL, // e.g. amqp://localhost:5672
  // Dev default is deterministic so sandbox/E2E runs verify consistently;
  // production MUST set BROKER_IDP_KEY (validated at factory time).
  idpKey: process.env.BROKER_IDP_KEY ?? 'dev-idp-broker-key-0123456789abcdef',
}));

export type BrokerConfigs = ConfigType<typeof brokerConfig>;
