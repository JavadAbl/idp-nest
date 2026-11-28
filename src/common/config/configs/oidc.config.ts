import process from 'node:process';
import { ConfigType, registerAs } from '@nestjs/config';
import Joi from 'joi';

export const oidcConfigValidationSchema = {
  OIDC_ISSUER: Joi.string().uri().required(),
  OIDC_COOKIE_KEYS: Joi.string().required(),
  OIDC_TTL_ACCESS: Joi.number().integer().min(60).default(600), // seconds (10 min)
  OIDC_TTL_REFRESH: Joi.number()
    .integer()
    .min(3600)
    .default(14 * 24 * 3600), // 14 days
  OIDC_TTL_SESSION: Joi.number()
    .integer()
    .min(3600)
    .default(7 * 24 * 3600), // 7 days
  OIDC_JWKS_PATH: Joi.string().default('jwks.json'),
};

// config
export const oidcConfig = registerAs('oidc', () => ({
  issuer: process.env.OIDC_ISSUER!,
  cookieKeys: process.env.OIDC_COOKIE_KEYS!.split(',').map((k) => k.trim()),
  ttlAccess: Number(process.env.OIDC_TTL_ACCESS ?? 600),
  ttlRefresh: Number(process.env.OIDC_TTL_REFRESH ?? 14 * 24 * 3600),
  ttlSession: Number(process.env.OIDC_TTL_SESSION ?? 7 * 24 * 3600),
  jwksPath: process.env.OIDC_JWKS_PATH ?? 'jwks.json',
}));

export type OidcConfigs = ConfigType<typeof oidcConfig>;
