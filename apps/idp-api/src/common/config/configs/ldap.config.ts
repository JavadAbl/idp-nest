import process from 'node:process';
import { ConfigType, registerAs } from '@nestjs/config';
import Joi from 'joi';

export const ldapConfigValidationSchema = {
  // AD connection. When LDAP_URL is absent, the AD source runs in dev mode
  // (IDENTITY_DEV_MODE=true) with a fixture user; production requires real values.
  LDAP_URL: Joi.string().optional(),
  LDAP_BIND_DN: Joi.string().optional(),
  LDAP_BIND_PASSWORD: Joi.string().optional(),
  LDAP_USER_BASE: Joi.string().optional(),
  LDAP_UPN_DOMAIN: Joi.string().optional(),
  LDAP_CA_CERT_PATH: Joi.string().optional(),
  IDENTITY_DEV_MODE: Joi.string().valid('true', 'false').default('false'),
};

// config
export const ldapConfig = registerAs('ldap', () => ({
  url: process.env.LDAP_URL, // e.g. ldaps://dc01.corp.local:636
  bindDn: process.env.LDAP_BIND_DN, // service account for searches
  bindPassword: process.env.LDAP_BIND_PASSWORD,
  userBase: process.env.LDAP_USER_BASE, // e.g. DC=corp,DC=local
  upnDomain: process.env.LDAP_UPN_DOMAIN, // e.g. corp.local — UPN bind: user@corp.local
  caCertPath: process.env.LDAP_CA_CERT_PATH,
  devMode: process.env.IDENTITY_DEV_MODE === 'true',
}));

export type LdapConfigs = ConfigType<typeof ldapConfig>;
