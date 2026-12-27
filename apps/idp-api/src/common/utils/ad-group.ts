/**
 * Shared AD group name helpers (docs/03).
 *
 * AD `memberOf` arrives as distinguished names (CN=Inventory-Admins,OU=...),
 * but the admin console and the group rules match on the group's CN
 * (case-insensitive). One place owns that parsing so login, sync, and the
 * admin API never drift.
 */

export interface ParsedAdGroup {
  /** Lowercased CN — the match key stored on AdGroup.groupKey. */
  groupKey: string;
  /** CN as displayed in the console. */
  groupName: string;
  /** Full distinguishedName when the source gave one. */
  dn?: string;
}

/** Extract the CN from a DN, or clean up a raw group name. */
export function cnOf(group: string): string {
  const dn = group.match(/^cn=([^,]+)/i);
  return (dn ? dn[1] : group).trim();
}

export function parseAdGroup(group: string): ParsedAdGroup | null {
  const raw = group.trim();
  if (!raw) return null;
  const name = cnOf(raw);
  if (!name) return null;
  const isDn = /^cn=/i.test(raw);
  return {
    groupKey: name.toLowerCase(),
    groupName: name,
    ...(isDn ? { dn: raw } : {}),
  };
}

/** Deduplicate a raw memberOf list into canonical parsed groups. */
export function parseAdGroups(groups: string[]): ParsedAdGroup[] {
  const byKey = new Map<string, ParsedAdGroup>();
  for (const g of groups) {
    const parsed = parseAdGroup(g);
    if (!parsed) continue;
    // Prefer a DN-carrying entry when the same group appears twice.
    if (!byKey.has(parsed.groupKey) || (parsed.dn && !byKey.get(parsed.groupKey)!.dn)) {
      byKey.set(parsed.groupKey, parsed);
    }
  }
  return [...byKey.values()];
}
