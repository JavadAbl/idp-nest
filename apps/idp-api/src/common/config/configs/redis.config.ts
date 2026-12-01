import process from 'node:process';
import { ConfigType, registerAs } from '@nestjs/config';
import Joi from 'joi';

export const redisConfigValidationSchema = {
  // Optional in dev: when absent, the oidc-provider adapter falls back to in-memory
  // storage (single process only — never use in production).
  REDIS_URL: Joi.string().uri().optional(),
};

// config
export const redisConfig = registerAs('redis', () => ({
  url: process.env.REDIS_URL, // e.g. redis://localhost:6379
}));

export type RedisConfigs = ConfigType<typeof redisConfig>;
