#!/usr/bin/env node
/**
 * Probe the dev Samba DC the way AdIdentitySource.listUsers() does: bind as
 * the service account, paged subtree search, decode objectSid + userAccountControl.
 * Used to validate the sync wiring against a real directory (docs/13).
 *
 * Usage: node scripts/ad-list-probe.mjs <bindDn> <password>
 */
import { Client } from 'ldapts';
import process from 'node:process';

const [bindDn, bindPassword] = process.argv.slice(2);
const URL = process.env.LDAP_URL ?? 'ldaps://localhost:6360';
const BASE = process.env.LDAP_USER_BASE ?? 'DC=corp,DC=local';

function sidToString(value) {
  if (typeof value === 'string' && /^S-\d+-\d+/.test(value)) return value;
  const buf = Array.isArray(value) ? value[0] : value;
  if (!Buffer.isBuffer(buf) || buf.length < 8) return null;
  const revision = buf[0];
  const subCount = buf[1];
  if (buf.length < 8 + subCount * 4) return null;
  const authority = buf.readUInt16BE(2) * 0x100000000 + buf.readUInt32BE(4);
  const parts = [`S-${revision}`, String(authority)];
  for (let i = 0; i < subCount; i++) parts.push(String(buf.readUInt32LE(8 + i * 4)));
  return parts.join('-');
}

const client = new Client({ url: URL, tlsOptions: { rejectUnauthorized: false } });
try {
  await client.bind(bindDn, bindPassword);
  const { searchEntries } = await client.search(BASE, {
    scope: 'sub',
    filter: '(&(objectCategory=person)(objectClass=user)(!(sAMAccountName=*$)))',
    attributes: ['objectSid', 'sAMAccountName', 'mail', 'displayName', 'cn', 'userAccountControl', 'distinguishedName'],
    paged: { pageSize: 500 },
  });

  console.log(`entries: ${searchEntries.length}\n`);
  for (const e of searchEntries) {
    const sid = sidToString(e.objectSid);
    const uac = Number(Array.isArray(e.userAccountControl) ? e.userAccountControl[0] : e.userAccountControl);
    const disabled = (uac & 0x2) !== 0;
    console.log(
      [
        String(e.sAMAccountName ?? '?').padEnd(16),
        (sid ?? '<unreadable objectSid>').padEnd(48),
        `uac=0x${uac.toString(16)}`,
        disabled ? 'DISABLED' : 'enabled',
        e.displayName ? `"${e.displayName}"` : '',
      ].join('  '),
    );
  }
} finally {
  await client.unbind().catch(() => undefined);
}
