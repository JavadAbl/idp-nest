import process from 'node:process';
import { ConfigType, registerAs } from '@nestjs/config';
import Joi from 'joi';

export type Jwk = Record<string, unknown>;

export interface Jwks {
  keys: Jwk[];
}

/** Parse and shape-check the JWKS carried by OIDC_JWKS (env JSON, not a file). */
export function parseJwks(raw: string): Jwks {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`OIDC_JWKS is not valid JSON: ${(err as Error).message}`);
  }
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    !Array.isArray((parsed as { keys?: unknown }).keys) ||
    (parsed as { keys: unknown[] }).keys.length === 0
  ) {
    throw new Error('OIDC_JWKS must be a JWKS object with a non-empty "keys" array');
  }
  return parsed as Jwks;
}

/** Strip private members (`d`) — verification only needs the public half. */
export function publicJwks(jwks: Jwks): Jwks {
  return { keys: jwks.keys.map(({ d: _d, ...pub }) => pub) };
}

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
  // Full signing keyset as single-line JSON: {"keys":[{...ES256...}]}.
  OIDC_JWKS: Joi.string()
    .required()
    .custom((value: string, helpers) => {
      try {
        parseJwks(value);
        return value;
      } catch {
        return helpers.error('any.invalid');
      }
    })
    .messages({
      'any.invalid': 'OIDC_JWKS must be a valid JWKS JSON object with a non-empty "keys" array',
    }),
};

// config
export const oidcConfig = registerAs('oidc', () => ({
  issuer: process.env.OIDC_ISSUER!,
  cookieKeys: process.env.OIDC_COOKIE_KEYS!.split(',').map((k) => k.trim()),
  ttlAccess: Number(process.env.OIDC_TTL_ACCESS ?? 600),
  ttlRefresh: Number(process.env.OIDC_TTL_REFRESH ?? 14 * 24 * 3600),
  ttlSession: Number(process.env.OIDC_TTL_SESSION ?? 7 * 24 * 3600),
  jwks: parseJwks(process.env.OIDC_JWKS ?? ''),
}));

export type OidcConfigs = ConfigType<typeof oidcConfig>;
