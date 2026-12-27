import { describe, expect, it } from 'vitest';
import {
  escapeLdapFilterBinary,
  isAccountDisabled,
  isSidString,
  sidToString,
  sidWithRid,
  UAC_ACCOUNT_DISABLE,
} from './sid.js';

/**
 * objectSid is a binary LDAP attribute. ldapts hands it back as a Buffer and
 * `String(buffer)` corrupts it, so users were canonicalised on an unstable
 * key. These are real-world SID byte vectors.
 */
function sidBuffer(parts: number[], authority = 5, revision = 1): Buffer {
  const buf = Buffer.alloc(8 + parts.length * 4);
  buf[0] = revision;
  buf[1] = parts.length;
  buf.writeUInt16BE(Math.floor(authority / 0x100000000), 2);
  buf.writeUInt32BE(authority % 0x100000000, 4);
  parts.forEach((sub, i) => buf.writeUInt32LE(sub, 8 + i * 4));
  return buf;
}

describe('sidToString', () => {
  it('decodes the domain SID shape AD returns for a user', () => {
    // S-1-5-21-<domain>-<domain>-<domain>-<rid> — the 21 is itself a sub-authority
    const buf = sidBuffer([21, 3623811015, 3361044348, 30300820, 1013]);
    expect(sidToString(buf)).toBe('S-1-5-21-3623811015-3361044348-30300820-1013');
  });

  it('decodes the well-known local SYSTEM / Everyone SIDs', () => {
    expect(sidToString(sidBuffer([18]))).toBe('S-1-5-18');
    expect(sidToString(sidBuffer([0]))).toBe('S-1-5-0');
  });

  it('decodes a domain SID with a large RID (no signed-int overflow)', () => {
    const buf = sidBuffer([21, 2147483648, 2147483648, 0, 4294967295]);
    expect(sidToString(buf)).toBe('S-1-5-21-2147483648-2147483648-0-4294967295');
  });

  it('passes through a textual SID', () => {
    expect(sidToString('S-1-5-21-1-2-3-500')).toBe('S-1-5-21-1-2-3-500');
  });

  it('returns null for values that are not SIDs', () => {
    expect(sidToString(undefined)).toBeNull();
    expect(sidToString(null)).toBeNull();
    expect(sidToString('not-a-sid')).toBeNull();
    expect(sidToString(Buffer.from('short'))).toBeNull();
    // sub-authority count larger than the buffer
    const truncated = sidBuffer([1, 2, 3]);
    expect(sidToString(truncated.subarray(0, 12))).toBeNull();
  });

  it('handles the single-element Buffer[] shape', () => {
    const buf = sidBuffer([21, 500]);
    expect(sidToString([buf])).toBe('S-1-5-21-500');
  });
});

describe('isSidString', () => {
  it('accepts canonical forms only', () => {
    expect(isSidString('S-1-5-21-1-2-3-1001')).toBe(true);
    expect(isSidString('S-1-5-18')).toBe(true); // valid SID, just not a domain user
    expect(isSidString('S-1-5')).toBe(false); // authority only
    expect(isSidString('123')).toBe(false);
  });
});

describe('primaryGroupSid (sidWithRid)', () => {
  it('replaces the last sub-authority with the primary group RID', () => {
    // user S-1-5-21-1-2-3-1013, primaryGroupID 513 → Domain Users SID
    const user = sidBuffer([21, 3623811015, 3361044348, 30300820, 1013]);
    const group = sidWithRid(user, 513)!;
    expect(sidToString(group)).toBe('S-1-5-21-3623811015-3361044348-30300820-513');
    // original buffer must not be mutated in place
    expect(sidToString(user)).toBe('S-1-5-21-3623811015-3361044348-30300820-1013');
  });

  it('returns null for missing/short values', () => {
    expect(sidWithRid(undefined, 513)).toBeNull();
    expect(sidWithRid(Buffer.from('short'), 513)).toBeNull();
  });
});

describe('escapeLdapFilterBinary', () => {
  it('escapes filter-structural and non-printable bytes for SID filters', () => {
    const sid = sidBuffer([21, 3623811015, 3361044348, 30300820, 513]);
    const escaped = escapeLdapFilterBinary(sid);
    // every byte is either a safe printable char or a \xx escape sequence
    expect(escaped).toMatch(/^(\\[0-9a-f]{2}|[^()*\\\0])+$/);
    expect(escaped.startsWith('\\01\\05\\00')).toBe(true);
    // a raw NUL / unescaped parenthesis or asterisk may not survive
    expect(escaped).not.toContain('\0');
    expect(escaped.replace(/\\[0-9a-f]{2}/g, '#')).not.toMatch(/[()*]/);
  });
});

describe('userAccountControl decoding', () => {
  it('reads ACCOUNTDISABLE (0x2) out of the low bits', () => {
    expect(isAccountDisabled(0x0200)).toBe(false); // NORMAL_ACCOUNT
    expect(isAccountDisabled(0x0202)).toBe(true); // NORMAL_ACCOUNT | ACCOUNTDISABLE
    expect(isAccountDisabled(0x0200 | UAC_ACCOUNT_DISABLE)).toBe(true);
    expect(isAccountDisabled('514')).toBe(true); // string from an LDIF-style server
    expect(isAccountDisabled('512')).toBe(false);
  });

  it('treats missing/garbage values as enabled rather than silently disabling', () => {
    expect(isAccountDisabled(undefined)).toBe(false);
    expect(isAccountDisabled(null)).toBe(false);
    expect(isAccountDisabled('garbage')).toBe(false);
  });
});
