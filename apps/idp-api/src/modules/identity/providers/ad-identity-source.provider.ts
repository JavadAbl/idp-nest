import { Injectable, Logger } from '@nestjs/common';
import { Client } from 'ldapts';
import { ConfigService } from '@nestjs/config';
import * as fs from 'node:fs';
import {
  AdDirectoryUser,
  IdentitySourceContract,
  IdentitySourceResult,
} from '../contracts/identity-source.contract.js';
import { LdapConfigs } from '#common/config/configs/ldap.config.js';
import { Configs } from '#common/config/config.type.js';
import { isProd } from '#common/config/configs/app.config.js';
import { isAccountDisabled, sidToString } from '#common/utils/sid.js';

/** Attributes the sync cares about (docs/03). */
const DIRECTORY_ATTRIBUTES = [
  'objectSid',
  'sAMAccountName',
  'mail',
  'displayName',
  'cn',
  'userAccountControl',
  'distinguishedName',
];

/**
 * AD identity source — LDAPS bind with the user's UPN (docs/03).
 * The IdP never sees or stores the password beyond the transient bind call.
 *
 * Two entry points:
 *   - authenticate(): one user, bound as themselves (the login path);
 *   - listUsers(): the whole directory, bound as the service account
 *     (LDAP_BIND_DN/LDAP_BIND_PASSWORD) — feeds the admin sync, so claims can
 *     be pre-assigned to accounts that have never logged in.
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

    const client = new Client(this.clientOptions(config));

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

      // objectSid is BINARY — String(buffer) would corrupt it (utils/sid.ts).
      const externalId = sidToString(entry.objectSid);
      if (!externalId) {
        this.logger.error(`AD bind for ${upn} returned an unreadable objectSid — cannot canonicalise the user`);
        return null;
      }

      return {
        externalId,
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

  /**
   * Full directory listing for the admin sync (docs/03). Requires a service
   * account — the login-path credentials are never available here.
   *
   * Paging is handled inside ldapts (`Client.search` drives the
   * PagedResultsControl), so a 10k-user domain is read in 500-entry pages
   * instead of tripping AD's default 1000-entry size limit.
   */
  async listUsers(): Promise<AdDirectoryUser[]> {
    const config = this.configService.getOrThrow<LdapConfigs>('ldap');

    if (config.devMode) {
      throw new Error(
        'directory sync is unavailable in dev mode — set IDENTITY_DEV_MODE=false and the LDAP_* variables (docs/13)',
      );
    }
    if (!config.url || !config.userBase) {
      throw new Error('directory sync misconfigured: LDAP_URL and LDAP_USER_BASE are required');
    }
    if (!config.bindDn || !config.bindPassword) {
      throw new Error('directory sync requires LDAP_BIND_DN and LDAP_BIND_PASSWORD (service account)');
    }

    const client = new Client(this.clientOptions(config));
    try {
      await client.bind(config.bindDn, config.bindPassword);

      const { searchEntries } = await client.search(config.userBase, {
        scope: 'sub',
        // person+user minus the machine accounts: computer objects are
        // objectClass=user too, and they all end in '$'.
        filter: '(&(objectCategory=person)(objectClass=user)(!(sAMAccountName=*$)))',
        attributes: DIRECTORY_ATTRIBUTES,
        paged: { pageSize: 500 },
      });

      const users: AdDirectoryUser[] = [];
      let unreadable = 0;
      for (const entry of searchEntries) {
        const externalId = sidToString(entry.objectSid);
        const username = entry.sAMAccountName ? String(entry.sAMAccountName) : '';
        if (!externalId || !username) {
          unreadable++;
          continue;
        }
        users.push({
          externalId,
          username,
          email: entry.mail ? String(entry.mail) : undefined,
          displayName:
            (entry.displayName ? String(entry.displayName) : undefined) ??
            (entry.cn ? String(entry.cn) : undefined),
          enabled: !isAccountDisabled(entry.userAccountControl),
          distinguishedName: entry.distinguishedName ? String(entry.distinguishedName) : undefined,
        });
      }

      if (unreadable > 0) {
        this.logger.warn(`directory listing skipped ${unreadable} entries without a decodable objectSid/sAMAccountName`);
      }
      this.logger.log(`directory listing returned ${users.length} user accounts`);
      return users;
    } finally {
      await client.unbind().catch(() => undefined);
    }
  }

  /** TLS options shared by both entry points; refuses insecure TLS in prod. */
  private clientOptions(config: LdapConfigs): ConstructorParameters<typeof Client>[0] {
    const insecure = config.tlsInsecureSkipVerify;
    if (insecure && isProd()) {
      throw new Error('LDAP_TLS_INSECURE_SKIP_VERIFY must never be enabled in production');
    }
    if (!insecure && !config.caCertPath) {
      // Keep the docs/08 rule visible: production always validates.
      return { url: config.url! };
    }
    return {
      url: config.url!,
      tlsOptions: {
        ...(config.caCertPath ? { ca: [fs.readFileSync(config.caCertPath)] } : {}),
        ...(insecure ? { rejectUnauthorized: false } : {}),
      },
    };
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
