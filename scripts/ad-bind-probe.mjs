#!/usr/bin/env node
/**
 * Probe a single UPN bind against the dev DC (same call the login path makes).
 * Usage: node scripts/ad-bind-probe.mjs <username> <password>
 */
import { Client } from 'ldapts';
import process from 'node:process';

const [username, password] = process.argv.slice(2);
const URL = process.env.LDAP_URL ?? 'ldaps://localhost:6360';
const UPN_DOMAIN = process.env.LDAP_UPN_DOMAIN ?? 'corp.local';
const BASE = process.env.LDAP_USER_BASE ?? 'DC=corp,DC=local';

const upn = `${username}@${UPN_DOMAIN}`;
const client = new Client({ url: URL, tlsOptions: { rejectUnauthorized: false } });
try {
  await client.bind(upn, password);
  console.log(`bind OK: ${upn}`);
  const { searchEntries } = await client.search(BASE, {
    scope: 'sub',
    filter: `(&(objectClass=user)(userPrincipalName=${upn}))`,
    attributes: ['objectSid', 'sAMAccountName', 'userPrincipalName', 'memberOf'],
  });
  console.log(`search entries: ${searchEntries.length}`);
  for (const e of searchEntries) {
    console.log({
      dn: e.dn,
      sAMAccountName: e.sAMAccountName,
      userPrincipalName: e.userPrincipalName,
      objectSid: Buffer.isBuffer(e.objectSid) ? e.objectSid.toString('hex') : e.objectSid,
      memberOf: e.memberOf,
    });
  }
} catch (err) {
  console.error(`bind FAILED for ${upn}: ${err.statusCode ?? ''} ${err.name}: ${err.message}`);
  process.exitCode = 1;
} finally {
  await client.unbind().catch(() => undefined);
}
