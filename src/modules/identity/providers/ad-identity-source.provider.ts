import { Injectable, Logger } from '@nestjs/common';
import { Client } from 'ldapts';
import { ConfigService } from '@nestjs/config';
import * as fs from 'node:fs';
import { IdentitySourceContract, IdentitySourceResult } from '../contracts/identity-source.contract.js';
import { LdapConfigs } from '#common/config/configs/ldap.config.js';
import { Configs } from '#common/config/config.type.js';
import { isProd } from '#common/config/configs/app.config.js';

/**
 * AD identity source — LDAPS bind with the user's UPN (docs/03).
 * The IdP never sees or stores the password beyond the transient bind call.
 *
 * Dev mode (IDENTITY_DEV_MODE=true, non-prod only): a fixture user stands in
 * for a real domain controller so the login flow is testable without AD.
 * Production hard-fails if real LDAP settings are missing.
 */
@Injectable()
export class AdIdentitySource extends IdentitySourceContract {
  readonly source = 'ad' as const;
  private readonly logger = new Logger(AdIdentitySource.name);

  constructor(private readonly configService: ConfigService<Configs>) {
    super();
  }

  async authenticate(username: string, password: string): Promise<IdentitySourceResult | null> {
    const config = this.configService.getOrThrow<LdapConfigs>('ldap');

    if (config.devMode) {
      if (isProd()) {
        throw new Error('IDENTITY_DEV_MODE must never be enabled in production');
      }
      return this.devAuthenticate(username, password);
    }

    if (!config.url || !config.upnDomain || !config.userBase) {
      throw new Error('AD source misconfigured: LDAP_URL, LDAP_UPN_DOMAIN and LDAP_USER_BASE are required');
    }

    const client = new Client({
      url: config.url,
      ...(config.caCertPath
        ? { tlsOptions: { ca: [fs.readFileSync(config.caCertPath)] } }
        : undefined),
    });

    try {
      // 1) Bind as the user — AD verifies the password.
      const upn = `${username}@${config.upnDomain}`;
      await client.bind(upn, password);

      // 2) Read attributes via the service account (or the fresh bind).
      const { searchEntries } = await client.search(config.userBase, {
        scope: 'sub',
        filter: `(&(objectClass=user)(userPrincipalName=${upn}))`,
        attributes: ['objectSid', 'mail', 'displayName', 'memberOf', 'sAMAccountName'],
      });

      const entry = searchEntries[0];
      if (!entry) {
        // Bound but not found by search — treat as failed identity resolution.
        this.logger.warn(`AD bind succeeded for ${upn} but search returned no entry`);
        return null;
      }

      return {
        externalId: String(entry.objectSid ?? ''),
        username: String(entry.sAMAccountName ?? username),
        email: entry.mail ? String(entry.mail) : undefined,
        displayName: entry.displayName ? String(entry.displayName) : undefined,
        groups: Array.isArray(entry.memberOf)
          ? entry.memberOf.map(String)
          : entry.memberOf
            ? [String(entry.memberOf)]
            : [],
      };
    } catch (err: any) {
      if (err?.statusCode === 49 || err?.name === 'InvalidCredentialsError' || err?.code === 49) {
        return null; // wrong password — not an infrastructure error
      }
      throw err; // AD unreachable / TLS failure etc.
    } finally {
      await client.unbind().catch(() => undefined);
    }
  }

  /** Fixture user for dev/test without a domain controller. */
  private devAuthenticate(username: string, password: string): IdentitySourceResult | null {
    if (username === 'jdoe' && password === 'domain-password-123') {
      return {
        externalId: 'S-1-5-21-3623811015-3361044348-30300820-1013',
        username: 'jdoe',
        email: 'jdoe@corp.local',
        displayName: 'Jane Doe (dev AD)',
        groups: ['Domain Users'],
      };
    }
    return null;
  }
}
