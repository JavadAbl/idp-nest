import process from 'node:process';
import { ConfigType, registerAs } from '@nestjs/config';
import Joi from 'joi';

export const ldapConfigValidationSchema = {
  // AD connection. When LDAP_URL is absent, the AD source runs in dev mode
  // (IDENTITY_DEV_MODE=true) with a fixture user; production requires real values.
  LDAP_URL: Joi.string().optional(),
  // Service account used ONLY by directory sync (listUsers). The login path
  // binds as the user themselves and never touches these.
  LDAP_BIND_DN: Joi.string().optional(),
  LDAP_BIND_PASSWORD: Joi.string().optional(),
  LDAP_USER_BASE: Joi.string().optional(),
  LDAP_UPN_DOMAIN: Joi.string().optional(),
  LDAP_CA_CERT_PATH: Joi.string().optional(),
  // Dev-only escape hatch for a self-signed DC certificate. Refused when
  // NODE_ENV is production (same guard style as IDENTITY_DEV_MODE).
  LDAP_TLS_INSECURE_SKIP_VERIFY: Joi.string().valid('true', 'false').default('false'),
  IDENTITY_DEV_MODE: Joi.string().valid('true', 'false').default('false'),
  // Directory sync schedule. 0 = manual only (POST /api/ad/sync).
  AD_SYNC_INTERVAL_MINUTES: Joi.number().integer().min(0).max(1440).default(0),
  AD_SYNC_ON_STARTUP: Joi.string().valid('true', 'false').default('false'),
};

// config
export const ldapConfig = registerAs('ldap', () => ({
  url: process.env.LDAP_URL, // e.g. ldaps://dc01.corp.local:636
  bindDn: process.env.LDAP_BIND_DN, // service account for directory sync
  bindPassword: process.env.LDAP_BIND_PASSWORD,
  userBase: process.env.LDAP_USER_BASE, // e.g. DC=corp,DC=local
  upnDomain: process.env.LDAP_UPN_DOMAIN, // e.g. corp.local — UPN bind: user@corp.local
  caCertPath: process.env.LDAP_CA_CERT_PATH,
  tlsInsecureSkipVerify: process.env.LDAP_TLS_INSECURE_SKIP_VERIFY === 'true',
  devMode: process.env.IDENTITY_DEV_MODE === 'true',
  sync: {
    intervalMinutes: Number(process.env.AD_SYNC_INTERVAL_MINUTES ?? 0),
    onStartup: process.env.AD_SYNC_ON_STARTUP === 'true',
  },
}));

export type LdapConfigs = ConfigType<typeof ldapConfig>;
