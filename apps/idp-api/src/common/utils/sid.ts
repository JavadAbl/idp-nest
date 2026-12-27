/**
 * Windows security identifier (SID) decoding (docs/03).
 *
 * AD returns objectSid as a BINARY attribute. ldapts only UTF-8-decodes
 * attributes it does not recognise as binary, and a SID contains bytes that
 * are not valid UTF-8 — so `String(entry.objectSid)` produces garbage (or
 * "[object Object]"). Worse, the resulting string is unstable, which would
 * break the `(source, externalId)` key that users are canonicalised on.
 *
 * Binary layout (MS-DTYP §2.4.2):
 *   revision   (1 byte)
 *   subCount   (1 byte)
 *   authority  (6 bytes, big-endian)
 *   subAuth[0..n] (4 bytes each, little-endian)
 *
 * Rendered as S-<revision>-<authority>-<sub0>-<sub1>…
 */

/** Canonical textual SID form, e.g. S-1-5-21-3623811015-3361044348-30300820-1013. */
const SID_STRING_RE = /^S-\d+-\d+(-\d+)+$/;

export function isSidString(value: unknown): value is string {
  return typeof value === 'string' && SID_STRING_RE.test(value);
}

/**
 * Decode a binary SID buffer into its canonical `S-1-5-21-…` string form.
 * Returns null when the value is missing, malformed, or not a SID at all.
 */
export function sidToString(value: unknown): string | null {
  // Some servers return objectSid already textual (RootDSE, LDIF exports).
  if (isSidString(value)) return value;

  const buf = firstBuffer(value);
  if (!buf || buf.length < 8) return null;

  const revision = buf[0];
  const subCount = buf[1];
  if (buf.length < 8 + subCount * 4) return null;

  // 48-bit big-endian authority: 16 high bits then 32 low bits.
  const authority = buf.readUInt16BE(2) * 0x100000000 + buf.readUInt32BE(4);

  const parts: string[] = [`S-${revision}`, String(authority)];
  for (let i = 0; i < subCount; i++) {
    parts.push(String(buf.readUInt32LE(8 + i * 4)));
  }
  return parts.join('-');
}

/** ldapts hands back Buffer, Buffer[], or string depending on the attribute. */
export function sidBuffer(value: unknown): Buffer | null {
  if (Buffer.isBuffer(value)) return value;
  if (Array.isArray(value) && Buffer.isBuffer(value[0])) return value[0];
  return null;
}

function firstBuffer(value: unknown): Buffer | null {
  return sidBuffer(value);
}

/**
 * Replace the last sub-authority (RID) of a binary SID with `rid`.
 *
 * AD's `memberOf` NEVER includes a user's primary group (MS-ADTS §2.2.6:
 * the `primaryGroupID` RID is stored on the user instead). To materialise
 * that group we build its SID from the user's objectSid and look it up.
 */
export function sidWithRid(value: unknown, rid: number): Buffer | null {
  const buf = sidBuffer(value);
  if (!buf || buf.length < 12) return null;
  const out = Buffer.from(buf);
  out.writeUInt32LE(rid, out.length - 4);
  return out;
}

/**
 * Escape a binary value for an LDAP search filter (RFC 4515 §3): every byte
 * not in the safe set becomes `\xx`. SIDs contain arbitrary bytes, so
 * escaping all non-printable/structural bytes is required for a valid
 * `(objectSid=<escaped>)` filter.
 */
export function escapeLdapFilterBinary(buf: Buffer): string {
  let out = '';
  for (const b of buf) {
    if (b >= 0x20 && b <= 0x7e && b !== 0x28 && b !== 0x29 && b !== 0x2a && b !== 0x5c && b !== 0x00) {
      out += String.fromCharCode(b);
    } else {
      out += '\\' + b.toString(16).padStart(2, '0');
    }
  }
  return out;
}

/**
 * AD `userAccountControl` (MS-ADTS §2.2.16): 0x0002 is ACCOUNTDISABLE.
 * Interactive users normally carry 0x0200 (NORMAL_ACCOUNT) as well.
 */
export const UAC_ACCOUNT_DISABLE = 0x0002;

export function isAccountDisabled(userAccountControl: unknown): boolean {
  const raw = Array.isArray(userAccountControl) ? userAccountControl[0] : userAccountControl;
  const uac = Number(raw);
  if (!Number.isFinite(uac)) return false;
  return (uac & UAC_ACCOUNT_DISABLE) !== 0;
}
