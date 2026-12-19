import process from 'node:process';
import { ConfigType, registerAs } from '@nestjs/config';
import Joi from 'joi';
import { APP_ENVIRONMENTS } from '../envs.js';

export const appConfigValidationSchema = {
  APP_PORT: Joi.number().port().required(),
  NODE_ENV: Joi.string()
    .valid(...APP_ENVIRONMENTS)
    .required(),
  // Which generation of the branded login page to serve (see
  // modules/identity/views/): 'v1' the original band layout, 'v2' the
  // animated 3D-vault scene, 'v3' the band×scene hybrid. Defaults to v1.
  LOGIN_PAGE_VERSION: Joi.string().valid('v1', 'v2', 'v3').default('v1'),
};

export const LOGIN_PAGE_VERSIONS = ['v1', 'v2', 'v3'] as const;
export type LoginPageVersion = (typeof LOGIN_PAGE_VERSIONS)[number];

export const loginPageVersion = (): LoginPageVersion => {
  const raw = process.env.LOGIN_PAGE_VERSION;
  return LOGIN_PAGE_VERSIONS.includes(raw as LoginPageVersion) ? (raw as LoginPageVersion) : 'v1';
};

// config
export const appConfig = registerAs('app', () => ({
  env: process.env.NODE_ENV!,
  port: process.env.APP_PORT!,
  loginPageVersion: process.env.LOGIN_PAGE_VERSION ?? 'v1',
}));

export type AppConfigs = ConfigType<typeof appConfig>;

export const isProd = (): boolean => {
  return process?.env?.NODE_ENV?.startsWith('prod') ?? false;
};

export const isDev = (): boolean => {
  return process?.env?.NODE_ENV?.startsWith('dev') ?? true;
};
