import { useState } from 'react';
import { ShieldOff } from 'lucide-react';
import type {
  AdminUser,
  BundleView,
  EffectiveClaimsView,
  UserBundleRow,
  UserNamespacesView,
} from '../api/client.js';
import { Modal } from './Modal.js';
import { Tabs } from './Tabs.js';
import { ClaimTreePicker } from './ClaimTreePicker.js';

/**
 * UserDetailModal — the single-user operations, as daisyUI tabs inside a
 * modal (docs/15 UX pass) instead of one long stacked drawer under the grid:
 *
 * - Overview: identity facts + Revoke all sessions (the dangerous action
 *   gets its own quiet corner, not a spot in the middle of the page)
 * - Namespaces: memberships (login + grant gates)
 * - Bundles: assign/unassign curated claim collections
 * - Grants: the claim tree — direct grants editable, covered ones locked
 * - Effective: the token's-eye view of every held claim + provenance
 *
 * All state and API handlers stay in UsersPage; this is presentation.
 */

/** badge tone per provenance (effective-permissions table). */
const PROV_TONE: Record<string, string> = {
  admin: 'badge-info',
  'group-rule': 'badge-success',
  // legacy only: services could grant before the console-only policy
  broker: 'badge-warning',
  // curated collections assigned once to many users (Bundles page)
  bundle: 'badge-primary',
};
/** badge tone per catalog status (effective-permissions table). */
const CATALOG_TONE: Record<string, string> = {
  approved: 'badge-success',
  pending: 'badge-warning',
  retired: 'badge-error',
  absent: 'badge-ghost',
};

export function UserDetailModal({
  user,
  effective,
  grantKeys,
  coveredKeys,
  nsView,
  nsDraft,
  nsOptions,
  nsBusy,
  userBundles,
  allBundles,
  bundleBusy,
  busy,
  onClose,
  onGrantKeysChange,
  onGrant,
  onRevoke,
  onNsDraftChange,
  onNsSave,
  onBundleToggle,
  onRevokeAllSessions,
}: {
  user: AdminUser;
  effective: EffectiveClaimsView | null;
  /** staged direct grants (editable) + covered keys (locked rows) */
  grantKeys: string[];
  coveredKeys: string[];
  nsView: UserNamespacesView | null;
  nsDraft: string[];
  nsOptions: string[];
  nsBusy: boolean;
  userBundles: UserBundleRow[];
  allBundles: BundleView[];
  bundleBusy: boolean;
  busy: boolean;
  onClose: () => void;
  onGrantKeysChange: (next: string[]) => void;
  onGrant: () => void;
  onRevoke: (key: string) => void;
  onNsDraftChange: (next: string[]) => void;
  onNsSave: () => void;
  onBundleToggle: (bundle: BundleView, held: boolean) => void;
  onRevokeAllSessions: () => void;
}) {
  const [tab, setTab] = useState('overview');
  const grants = effective?.grants ?? [];

  return (
    <Modal
      title={user.username}
      description={
        user.source === 'ad'
          ? `AD account · ${user.displayName ?? user.username}`
          : `local account · ${user.displayName ?? user.username}`
      }
      size="xl"
      onClose={onClose}
    >
      <Tabs
        active={tab}
        onChange={setTab}
        tabs={[
          {
            key: 'overview',
            label: 'Overview',
            content: (
              <div className="flex flex-col gap-4">
                <dl className="grid grid-cols-1 gap-x-8 gap-y-3 sm:grid-cols-2">
                  <div>
                    <dt className="hint">Email</dt>
                    <dd className="text-sm">{user.email ?? 'no email'}</dd>
                  </div>
                  <div>
                    <dt className="hint">Source</dt>
                    <dd className="text-sm">
                      {user.source === 'ad' ? (
                        <>
                          AD · objectSid <code className="kbd kbd-sm">{user.externalId ?? 'unknown'}</code>
                        </>
                      ) : (
                        'local — password managed here'
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt className="hint">Created</dt>
                    <dd className="text-sm">{new Date(user.createdAt).toLocaleDateString()}</dd>
                  </div>
                  <div>
                    <dt className="hint">Status</dt>
                    <dd className="text-sm">
                      <span className={`badge badge-sm ${user.status === 'active' ? 'badge-success' : 'badge-ghost'}`}>{user.status}</span>
                      {user.source === 'ad' && user.adEnabled === false && (
                        <span className="badge badge-error badge-sm ml-1">disabled in AD</span>
                      )}
                    </dd>
                  </div>
                  {user.source === 'ad' && user.adSyncedAt && (
                    <div className="sm:col-span-2">
                      <dt className="hint">Last directory sync</dt>
                      <dd className="text-sm">{new Date(user.adSyncedAt).toLocaleString()}</dd>
                    </div>
                  )}
                </dl>
                <p className="hint">
                  direct grants live on the user until revoked — directory group claims are governed by group
                  rules (Security page)
                </p>
                <div className="mt-auto flex justify-end border-t border-base-200 pt-3">
                  <button className="btn btn-error btn-outline btn-sm gap-2" disabled={busy} onClick={onRevokeAllSessions}>
                    <ShieldOff className="size-4" aria-hidden />
                    Revoke all sessions
                  </button>
                </div>
              </div>
            ),
          },
          {
            key: 'namespaces',
            label: 'Namespaces',
            content: (
              <div className="flex flex-col gap-3">
                <p className="hint">
                  a user may only log in to clients whose namespace they hold, and claims may only be granted
                  inside held namespaces — removing one is an instant revoke
                </p>
                <div className="flex flex-wrap gap-2 items-center">
                  {nsOptions.map((ns) => {
                    const on = nsDraft.includes(ns);
                    return (
                      <button
                        key={ns}
                        className={`btn btn-xs ${on ? 'btn-primary' : 'btn-outline'}`}
                        disabled={nsBusy}
                        onClick={() => onNsDraftChange(on ? nsDraft.filter((x) => x !== ns) : [...nsDraft, ns])}
                      >
                        {ns}
                      </button>
                    );
                  })}
                  {nsOptions.length === 0 && <span className="hint">no registered clients yet</span>}
                  <button className="btn btn-primary btn-xs" disabled={nsBusy || !nsView || sameSet(nsDraft, nsView?.namespaces ?? [])} onClick={onNsSave}>
                    save memberships
                  </button>
                </div>
                {nsView && (
                  <p className="hint">
                    current: {nsView.namespaces.length > 0 ? nsView.namespaces.join(' · ') : 'none — cannot log in anywhere'}
                  </p>
                )}
              </div>
            ),
          },
          {
            key: 'bundles',
            label: 'Bundles',
            content: (
              <div className="flex flex-col gap-3">
                <p className="hint">
                  a bundle is a named claim collection (Bundles page) — its keys union with direct grants at
                  mint time; no per-user grant rows are written, so editing the bundle re-propagates here.
                  Assigning requires the user to hold EVERY namespace the bundle draws from
                </p>
                <div className="flex flex-wrap gap-2 items-center">
                  {allBundles.map((b) => {
                    const held = userBundles.some((ub) => ub.id === b.id);
                    // Rule (docs/06): the user may receive the bundle only if
                    // they hold every namespace its claim set draws from —
                    // mirrors the per-claim gate: the IdP refuses the write, so
                    // the button is disabled and says why instead of letting the
                    // admin hit the server-side rejection.
                    const needed = [...new Set(b.claims.map((k) => k.split('.')[0]!))];
                    const missing = held
                      ? []
                      : needed.filter((ns) => !(user.namespaces ?? []).includes(ns));
                    const ineligible = !held && (user.status !== 'active' || missing.length > 0);
                    return (
                      <button
                        key={b.id}
                        className={`btn btn-xs ${held ? 'btn-primary' : ineligible ? 'btn-outline opacity-50' : 'btn-outline'}`}
                        disabled={bundleBusy || ineligible}
                        title={
                          `${b.claims.join('\n')}\n(${b.claims.length} claims)` +
                          (missing.length > 0
                            ? `\n⚠ needs: ${missing.join(', ')} — assign the namespace(s) first`
                            : '')
                        }
                        onClick={() => onBundleToggle(b, held)}
                      >
                        {held ? '✓' : missing.length > 0 ? '⊘' : '+'} {b.name}
                      </button>
                    );
                  })}
                  {allBundles.length === 0 && <span className="hint">no bundles defined yet (Bundles page)</span>}
                </div>
                {userBundles.length > 0 && (
                  <p className="hint">
                    holding: {userBundles.map((ub) => ub.name).join(' · ')} — contributing{' '}
                    {new Set(userBundles.flatMap((ub) => ub.claims)).size} distinct claims
                  </p>
                )}
              </div>
            ),
          },
          {
            key: 'grants',
            label: 'Grants',
            content: (
              <div className="flex flex-col gap-3">
                <ClaimTreePicker
                  label="Grant / revoke claims"
                  help="the tree opens showing current grants — checked rows are held (locked rows come from bundles/AD rules); pick more or uncheck to refine"
                  selected={grantKeys}
                  onChange={onGrantKeysChange}
                  covered={coveredKeys}
                  coveredNote="from bundle/AD rule"
                />
                <div className="flex flex-wrap gap-2">
                  <button
                    className="btn btn-primary btn-sm"
                    disabled={busy || grantKeys.length === 0}
                    onClick={onGrant}
                  >
                    Grant {grantKeys.length > 1 ? `${grantKeys.length} keys` : 'key'}
                  </button>
                  {grantKeys.map((k) => (
                    <button
                      key={k}
                      className="btn btn-error btn-outline btn-xs"
                      disabled={busy}
                      onClick={() => onRevoke(k)}
                    >
                      Revoke {k}
                    </button>
                  ))}
                </div>
                <p className="hint">
                  a service/controller pick checks all its children — unchecking one child splits the parent
                  into the rest; the IdP re-checks every key server-side
                </p>
              </div>
            ),
          },
          {
            key: 'effective',
            label: 'Effective',
            content: (
              <div className="flex flex-col gap-3">
                <h4 className="font-semibold">Effective permissions</h4>
                {effective === null ? (
                  <p className="hint">loading…</p>
                ) : grants.length === 0 ? (
                  <p className="hint">no grants — this user has no claims at their next token</p>
                ) : (
                  <div className="overflow-x-auto rounded-box border border-base-300">
                    <table className="table table-sm">
                      <thead>
                        <tr>
                          <th>Claim</th>
                          <th>Source</th>
                          <th>Catalog</th>
                          <th>Granted by</th>
                        </tr>
                      </thead>
                      <tbody>
                        {grants.map((g) => (
                          <tr key={g.claimKey}>
                            <td>
                              <code className="kbd kbd-sm">{g.claimKey}</code>
                              {g.claimKey.split('.').length < 3 && (
                                <span className="hint"> · wildcard (covers future actions)</span>
                              )}
                            </td>
                            <td>
                              <span
                                className={`badge badge-sm ${PROV_TONE[g.provenance] ?? 'badge-ghost'}`}
                                title={
                                  g.provenance === 'broker'
                                    ? `${g.grantedBy} — recorded before the console-only grant policy; services can no longer grant claims`
                                    : g.provenance === 'bundle'
                                      ? `${g.grantedBy} — a curated collection assigned on the Bundles page; the bundle is the source, not a per-user grant`
                                      : undefined
                                }
                              >
                                {g.provenance === 'group-rule'
                                  ? 'AD group'
                                  : g.provenance === 'broker'
                                    ? 'service (legacy)'
                                    : g.provenance === 'bundle'
                                      ? g.grantedBy.replace('bundle:', '')
                                      : 'admin'}
                              </span>
                            </td>
                            <td>
                              {g.claimKey.split('.').length < 3 ? (
                                <span className="hint">n/a (namespace)</span>
                              ) : (
                                <span className={`badge badge-sm ${CATALOG_TONE[g.catalogStatus] ?? 'badge-ghost'}`}>{g.catalogStatus}</span>
                              )}
                            </td>
                            <td className="hint">{g.reason ?? '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            ),
          },
        ]}
      />
    </Modal>
  );
}

/** order-insensitive equality for the namespace draft vs saved state */
function sameSet(a: string[], b: string[]): boolean {
  return JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
}
