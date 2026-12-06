import process from 'node:process';
import { ConfigType, registerAs } from '@nestjs/config';
import Joi from 'joi';

export const redisConfigValidationSchema = {
  // REQUIRED — the IdP keeps all ephemeral state (OIDC codes/grants/tokens/
  // sessions, login-throttle counters, the revocation deny-list, the
  // directory-sync lock) in Redis so any replica can serve any request.
  // There is deliberately no in-memory fallback: boot fails without it.
  REDIS_URL: Joi.string().uri().required(),
};

// config
export const redisConfig = registerAs('redis', () => ({
  url: process.env.REDIS_URL!, // e.g. redis://localhost:6379
}));

export type RedisConfigs = ConfigType<typeof redisConfig>;
