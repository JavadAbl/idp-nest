/**
 * Client-created user and role names carry their owning namespace as a
 * prefix: `<namespace>_<name>`. The unique columns (`User.username`,
 * `Role.name`) are global, so without the prefix two clients creating the
 * same bare name ('admin', 'editor') would collide. The namespace always
 * comes from the authenticated client row, never from the request body.
 *
 * Idempotent: a name that already carries the namespace prefix is returned
 * unchanged, so a client may send either 'admin' or 'sales_admin'.
 */
export function qualifyClientName(namespace: string, name: string): string {
  const ns = namespace.trim();
  const base = name.trim();
  if (!ns || !base) return base;
  const prefix = `${ns}_`;
  return base.startsWith(prefix) ? base : `${prefix}${base}`;
}
