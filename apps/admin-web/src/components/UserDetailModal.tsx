import { useState, type ReactNode } from 'react';
import {
  BadgeCheck,
  CalendarDays,
  CircleUser,
  Globe,
  KeyRound,
  LayoutDashboard,
  Mail,
  IdCard,
  PackagePlus,
  Pencil,
  Save,
  ScrollText,
  ShieldOff,
  TriangleAlert,
  X,
} from 'lucide-react';
import type {
  AdminUser,
  EffectiveClaimsView,
  RoleView,
  UserNamespacesView,
  UserRoleRow,
} from '../api/client.js';
import { Modal } from './Modal.js';
import { Tabs } from './Tabs.js';
import { ClaimTreePicker } from './ClaimTreePicker.js';
import {
  Alert,
  Button,
  Chip,
  CircularProgress,
  Paper,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
} from '@mui/material';

/**
 * UserDetailModal — the single-user operations, as daisyUI tabs inside a
 * modal (docs/15 UX pass) instead of one long stacked drawer under the grid.
 * Each panel is proper card UI, not a loose list: fact cards + a separated
 * danger zone (Overview), a toggle grid that tracks pending changes
 * (Namespaces), role rows that state their own eligibility (Roles), a
 * staged direct-grants pattern (Grants), and a summary-badged
 * permissions table (Effective).
 *
 * All state and API handlers stay in UsersPage; this is presentation.
 * Accessible names are test contracts — see Users.test.tsx before renaming
 * any button, tab, badge or title attribute.
 */

/** chip color per provenance (effective-permissions table). */
const PROV_TONE: Record<string, 'info' | 'success' | 'warning' | 'primary' | 'default'> = {
  admin: 'info',
  'group-rule': 'success',
  // legacy only: services could grant before the console-only policy
  broker: 'warning',
  // curated collections assigned once to many users (Roles page)
  role: 'primary',
};
/** chip color per catalog status (effective-permissions table). */
const CATALOG_TONE: Record<string, 'success' | 'warning' | 'error' | 'default'> = {
  approved: 'success',
  pending: 'warning',
  retired: 'error',
  absent: 'default',
};

/** compact labelled fact for the Overview grid — icon, label, value. */
function Fact({ icon, label, children }: { icon: ReactNode; label: string; children: ReactNode }) {
  return (
    <div className="flex items-start gap-3 rounded-lg border border-base-200 bg-base-200/30 px-3 py-2.5">
      <span className="text-base-content/40">{icon}</span>
      <div className="min-w-0">
        <dt className="hint">{label}</dt>
        <dd className="text-sm">{children}</dd>
      </div>
    </div>
  );
}

export function UserDetailModal({
  user,
  effective,
  grantKeys,
  directDirty,
  nsView,
  nsDraft,
  nsOptions,
  nsBusy,
  userRoles,
  allRoles,
  roleBusy,
  busy,
  editForm,
  editError,
  editBusy,
  onClose,
  onGrantKeysChange,
  onGrant,
  onNsDraftChange,
  onNsSave,
  onNsStatusChange,
  onNsStatusAll,
  onRoleToggle,
  onRevokeAllSessions,
  onEditFormChange,
  onEditSave,
}: {
  user: AdminUser;
  effective: EffectiveClaimsView | null;
  /** staged direct grant pattern; role and group sources remain independent */
  grantKeys: string[];
  directDirty: boolean;
  nsView: UserNamespacesView | null;
  nsDraft: string[];
  nsOptions: string[];
  nsBusy: boolean;
  userRoles: UserRoleRow[];
  allRoles: RoleView[];
  roleBusy: boolean;
  busy: boolean;
  editForm: {
    username: string;
    email: string;
    displayName: string;
    status: 'active' | 'disabled';
    password: string;
  };
  editError: string | null;
  editBusy: boolean;
  onClose: () => void;
  onGrantKeysChange: (next: string[]) => void;
  onGrant: () => void;
  onNsDraftChange: (next: string[]) => void;
  onNsSave: () => void;
  onNsStatusChange: (service: string, status: 'active' | 'disabled') => void;
  onNsStatusAll: (status: 'active' | 'disabled') => void;
  onRoleToggle: (role: RoleView, held: boolean) => void;
  onRevokeAllSessions: () => void;
  onEditFormChange: (next: {
    username: string;
    email: string;
    displayName: string;
    status: 'active' | 'disabled';
    password: string;
  }) => void;
  onEditSave: () => void;
}) {
  const [tab, setTab] = useState('overview');
  const isLocal = user.source === 'local';
  const grants = effective?.grants ?? [];
  const otherSourceGrants = grants.filter((grant) => grant.sourceType !== 'direct');

  // Namespaces: the draft vs saved delta, to badge what Save would change.
  const nsDirty = nsView !== null && !sameSet(nsDraft, nsView.namespaces);

  // Roles: how many of the user's distinct effective claims come from
  // roles — the headline over the assign list.
  const roleClaimCount = new Set(userRoles.flatMap((ur) => ur.claims)).size;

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
            label: (
              <span className="flex items-center gap-1.5">
                <LayoutDashboard className="size-4" aria-hidden />
                Overview
              </span>
            ),
            content: (
              <div className="flex flex-col gap-4">
                <dl className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <Fact icon={<Mail className="size-4" aria-hidden />} label="Email">
                    <span className="break-all">{user.email ?? 'no email'}</span>
                  </Fact>
                  <Fact icon={<CircleUser className="size-4" aria-hidden />} label="Source">
                    {user.source === 'ad' ? (
                      <>
                        AD · objectSid <code className="kbd kbd-sm">{user.externalId ?? 'unknown'}</code>
                      </>
                    ) : (
                      'local — password managed here'
                    )}
                  </Fact>
                  <Fact icon={<CalendarDays className="size-4" aria-hidden />} label="Created">
                    {new Date(user.createdAt).toLocaleDateString()}
                  </Fact>
                  <Fact icon={<ShieldOff className="size-4" aria-hidden />} label="Status">
                    <Chip size="small" color={user.status === 'active' ? 'success' : 'default'} label={user.status} />
                    {user.source === 'ad' && user.adEnabled === false && (
                      <Chip size="small" color="error" className="ml-1" label="disabled in AD" />
                    )}
                  </Fact>
                  {user.source === 'ad' && user.adSyncedAt && (
                    <div className="sm:col-span-2">
                      <Fact icon={<Globe className="size-4" aria-hidden />} label="Last directory sync">
                        {new Date(user.adSyncedAt).toLocaleString()}
                      </Fact>
                    </div>
                  )}
                </dl>
                <p className="hint">
                  direct grants live on the user until revoked — group namespaces, roles, and claims
                  are governed on the Groups page
                </p>
                {/* danger zone: separated + tinted so the destructive action
                    can't be mistaken for a neutral one */}
                <div className="mt-auto rounded-lg border border-error/25 bg-error/5 px-3 py-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="hint flex items-center gap-1.5">
                      <TriangleAlert className="size-3.5 shrink-0" aria-hidden />
                      signing out every device kills live tokens on their next refresh
                    </p>
                    <Button variant="outlined" color="error" size="small" className="gap-2" disabled={busy} onClick={onRevokeAllSessions}>
                      <ShieldOff className="size-4" aria-hidden />
                      Revoke all sessions
                    </Button>
                  </div>
                </div>
              </div>
            ),
          },
          {
            key: 'edit',
            label: (
              <span className="flex items-center gap-1.5">
                <Pencil className="size-4" aria-hidden />
                Edit
              </span>
            ),
            content: (
              <form
                className="flex flex-col gap-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  onEditSave();
                }}
                aria-label="edit user"
              >
                <p className="hint">
                  {isLocal
                    ? 'local account — you can edit profile fields, status, and set a new permanent password'
                    : 'AD account is read-only here — profile and password are managed in AD; only IdP status can be changed'}
                </p>
                <div className="grid gap-3 sm:grid-cols-2">
                  <TextField
                    label="Username"
                    size="small"
                    value={editForm.username}
                    disabled={!isLocal}
                    onChange={(e) => onEditFormChange({ ...editForm, username: e.target.value })}
                    slotProps={{ input: { autoComplete: 'off' } }}
                  />
                  <TextField
                    label="Email"
                    size="small"
                    type="email"
                    value={editForm.email}
                    disabled={!isLocal}
                    onChange={(e) => onEditFormChange({ ...editForm, email: e.target.value })}
                    slotProps={{ input: { autoComplete: 'off' } }}
                  />
                  <TextField
                    label="Display name"
                    size="small"
                    value={editForm.displayName}
                    disabled={!isLocal}
                    onChange={(e) => onEditFormChange({ ...editForm, displayName: e.target.value })}
                    slotProps={{ input: { autoComplete: 'off' } }}
                  />
                  <TextField
                    select
                    label="Status"
                    size="small"
                    value={editForm.status}
                    onChange={(e) =>
                      onEditFormChange({ ...editForm, status: e.target.value as 'active' | 'disabled' })
                    }
                    slotProps={{ select: { native: true }, inputLabel: { shrink: true } }}
                  >
                    <option value="active">active</option>
                    <option value="disabled">disabled</option>
                  </TextField>
                  {isLocal && (
                    <TextField
                      label="New password"
                      size="small"
                      type="password"
                      value={editForm.password}
                      onChange={(e) => onEditFormChange({ ...editForm, password: e.target.value })}
                      placeholder="leave blank to keep current"
                      slotProps={{ input: { autoComplete: 'new-password' } }}
                    />
                  )}
                </div>
                {!isLocal && (
                  <p className="hint">
                    AD user is flagged disabled when either this status is disabled or the directory reports it
                    disabled.
                  </p>
                )}
                {editError && (
                  <Alert severity="error" role="alert">
                    {editError}
                  </Alert>
                )}
                <div className="form-actions">
                  <Button variant="contained" size="small" type="submit" disabled={editBusy}>
                    <Save className="size-4" aria-hidden />
                    Save changes
                  </Button>
                </div>
              </form>
            ),
          },
          {
            key: 'namespaces',
            label: (
              <span className="flex items-center gap-1.5">
                <Globe className="size-4" aria-hidden />
                Namespaces
              </span>
            ),
            content: (
              <div className="flex flex-col gap-3">
                <p className="hint">
                  a user may only log in to clients whose namespace they hold, and claims may only be granted
                  inside held namespaces — removing one is an instant revoke. Each held namespace also has its
                  own active/disabled status; a disabled namespace blocks only that namespace.
                </p>
                {nsView && nsView.namespaces.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      variant="outlined"
                      size="small"
                      disabled={nsBusy}
                      onClick={() => onNsStatusAll('active')}
                    >
                      activate all
                    </Button>
                    <Button
                      variant="outlined"
                      color="error"
                      size="small"
                      disabled={nsBusy}
                      onClick={() => onNsStatusAll('disabled')}
                    >
                      disable all
                    </Button>
                  </div>
                )}<div className="flex flex-wrap items-center gap-2">
                  {nsOptions.map((ns) => {
                    const on = nsDraft.includes(ns);
                    const saved = nsView?.namespaces.includes(ns);
                    return (
                      <Button
                        key={ns}
                        // held=contained, pending-change=outlined contrast ring
                        variant={on ? 'contained' : 'outlined'}
                        color={on ? 'primary' : 'inherit'}
                        size="small"
                        className={on !== saved ? 'outline-2 outline-offset-2 outline-primary' : ''}
                        disabled={nsBusy}
                        title={on !== saved ? (on ? `adding ${ns} — not saved yet` : `removing ${ns} — not saved yet`) : undefined}
                        onClick={() => onNsDraftChange(on ? nsDraft.filter((x) => x !== ns) : [...nsDraft, ns])}
                      >
                        {ns}
                      </Button>
                    );
                  })}
                  {nsOptions.length === 0 && <span className="hint">no registered clients yet</span>}
                  <Button
                    variant="contained"
                    size="small"
                    className="gap-1.5"
                    disabled={nsBusy || !nsView || !nsDirty}
                    onClick={onNsSave}
                  >
                    <Save className="size-3.5" aria-hidden />
                    save memberships
                  </Button>
                  {nsDirty && <Chip size="small" color="warning" label="unsaved changes" />}
                </div>
                {nsView && nsView.rows.length > 0 && (
                  <div className="flex flex-col gap-2">
                    {nsView.rows.map((row) => (
                      <div
                        key={row.service}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-base-200 px-3 py-2"
                      >
                        <span className="flex items-center gap-2 text-sm">
                          <Chip size="small" label={row.service} />
                          <Chip
                            size="small"
                            color={row.status === 'active' ? 'success' : 'error'}
                            label={row.status}
                          />
                        </span>
                        <Button
                          variant="outlined"
                          size="small"
                          color={row.status === 'active' ? 'error' : 'success'}
                          disabled={nsBusy}
                          aria-label={`${row.status === 'active' ? 'disable' : 'activate'} ${row.service}`}
                          onClick={() =>
                            onNsStatusChange(row.service, row.status === 'active' ? 'disabled' : 'active')
                          }
                        >
                          {row.status === 'active' ? 'disable' : 'activate'}
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
                {nsView && (
                  <p className="hint">
                    current: {nsView.namespaces.length > 0 ? nsView.namespaces.join(' · ') : 'none — cannot log in anywhere'}
                  </p>
                )}
              </div>
            ),
          },
          {
            key: 'roles',
            label: (
              <span className="flex items-center gap-1.5">
                <IdCard className="size-4" aria-hidden />
                Roles
              </span>
            ),
            content: (
              <div className="flex flex-col gap-3">
                <p className="hint">
                  a role is a named claim collection from a single namespace (Roles page) — its keys union
                  with direct grants at mint time; no per-user grant rows are written, so editing the role
                  re-propagates here. Assigning requires the user to hold the role's namespace
                </p>
                {userRoles.length > 0 && (
                  <p className="flex items-center gap-1.5 text-sm">
                    <BadgeCheck className="size-4 shrink-0 text-success" aria-hidden />
                    holding {userRoles.map((ur) => ur.name).join(' · ')} — contributing{' '}
                    <strong>{roleClaimCount}</strong> distinct claims
                  </p>
                )}
                <div className="flex flex-col gap-2">
                  {allRoles.map((r) => {
                    const held = userRoles.some((ur) => ur.id === r.id);
                    // Rule (docs/06): the user may receive the role only if
                    // they hold its single namespace AND that membership is
                    // active — mirrors the per-claim gate: the IdP refuses the
                    // write, so the button is disabled and says why instead of
                    // letting the admin hit the server-side rejection.
                    const needed = [r.namespace];
                    const missing = held
                      ? []
                      : needed.filter((ns) => !(user.namespaces ?? []).includes(ns));
                    const namespaceDisabled = needed.some(
                      (ns) => user.namespaceStatuses?.[ns] === 'disabled',
                    );
                    const ineligible = !held && (user.status !== 'active' || missing.length > 0 || namespaceDisabled);
                    return (
                      <div
                        key={r.id}
                        className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border px-3 py-2.5 ${
                          held
                            ? 'border-primary/40 bg-primary/5'
                            : ineligible
                              ? 'border-base-200 bg-base-200/30 opacity-80'
                              : 'border-base-200 bg-base-100'
                        }`}
                      >
                        <div className="min-w-0">
                          <p className="flex items-center gap-2 text-sm font-medium">
                            {r.name}
                            {held && <Chip size="small" color="primary" label="assigned" />}
                            <Chip size="small" variant="outlined" className="font-mono" label={r.namespace} title="every claim key in the role shares this first segment" />
                            {missing.length > 0 && (
                              <Chip size="small" color="warning" title={`needs: ${missing.join(', ')}`} label={`needs ${missing.join(', ')}`} />
                            )}
                            {namespaceDisabled && (
                              <Chip size="small" color="error" label={`disabled in ${needed.join(', ')}`} />
                            )}
                          </p>
                          <p className="hint">
                            {r.claims.join(' · ')}{r.description ? ` — ${r.description}` : ''}
                          </p>
                        </div>
                        <Button
                          variant="outlined"
                          color={held ? 'error' : 'inherit'}
                          size="small"
                          className="shrink-0 gap-1.5"
                          disabled={roleBusy || ineligible}
                          // accessible name carries the role name (tests
                          // click by it) and says what the click does
                          aria-label={`${held ? 'remove' : 'assign'} ${r.name}`}
                          title={
                            `${r.claims.join('\n')}\n(${r.claims.length} claims)` +
                            (held
                              ? '\nremove this role'
                              : missing.length > 0
                                ? `\n⚠ needs: ${missing.join(', ')} — assign the namespace first`
                                : '\nassign this role')
                          }
                          onClick={() => onRoleToggle(r, held)}
                        >
                          {held ? (
                            <>
                              <X className="size-4" aria-hidden />
                              Remove
                            </>
                          ) : (
                            <>
                              <PackagePlus className="size-4" aria-hidden />
                              Assign
                            </>
                          )}
                        </Button>
                      </div>
                    );
                  })}
                  {allRoles.length === 0 && <p className="hint">no roles defined yet (Roles page)</p>}
                </div>
              </div>
            ),
          },
          {
            key: 'grants',
            label: (
              <span className="flex items-center gap-1.5">
                <KeyRound className="size-4" aria-hidden />
                Grants
              </span>
            ),
            content: (
              <div className="flex flex-col gap-3">
                <ClaimTreePicker
                  label="Direct grant pattern"
                  help="edit only direct grants here. Role and group contributions stay active until changed at their source."
                  selected={grantKeys}
                  onChange={onGrantKeysChange}
                />
                <Paper variant="outlined" sx={{ overflow: 'hidden' }}>
                  <div className="flex items-center gap-2 border-b border-base-300 px-3 py-2">
                    <h4 className="font-semibold">Role and group contributions</h4>
                    <Chip size="small" label={otherSourceGrants.length} />
                  </div>
                  {effective === null ? (
                    <div className="flex justify-center py-4" aria-label="loading source contributions">
                      <CircularProgress size={18} />
                    </div>
                  ) : otherSourceGrants.length === 0 ? (
                    <p className="hint px-3 py-3">no role or group claim contributions</p>
                  ) : (
                    <TableContainer sx={{ maxHeight: 220 }}>
                      <Table size="small" stickyHeader>
                        <TableHead>
                          <TableRow>
                            <TableCell>Claim</TableCell>
                            <TableCell>Source type</TableCell>
                            <TableCell>Source</TableCell>
                          </TableRow>
                        </TableHead>
                        <TableBody>
                          {otherSourceGrants.map((grant) => (
                            <TableRow key={`${grant.sourceType}:${grant.sourceId}:${grant.claimKey}`}>
                              <TableCell><code className="kbd kbd-sm">{grant.claimKey}</code></TableCell>
                              <TableCell>
                                {grant.sourceType === 'role'
                                  ? 'Role'
                                  : grant.sourceType === 'group-role'
                                    ? 'Group role'
                                    : 'Group claim'}
                              </TableCell>
                              <TableCell>{grant.sourceName}</TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </TableContainer>
                  )}
                </Paper>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="contained"
                    size="small"
                    disabled={busy || !directDirty}
                    onClick={onGrant}
                  >
                    Save direct grants
                  </Button>
                  {directDirty && <Chip size="small" color="warning" label="unsaved direct pattern" />}
                </div>
                <p className="hint">
                  saving replaces the complete direct pattern per namespace. Matching role or group claims
                  remain effective and are shown in the source list.
                </p>
              </div>
            ),
          },
          {
            key: 'effective',
            label: (
              <span className="flex items-center gap-1.5">
                <ScrollText className="size-4" aria-hidden />
                Effective
              </span>
            ),
            content: (
              <div className="flex flex-col gap-3">
                <h4 className="flex flex-wrap items-center gap-2 font-semibold">
                  Effective permissions
                  {effective !== null && grants.length > 0 && (
                    <Chip size="small" label={`${grants.length} claims`} />
                  )}
                  {effective !== null && grants.some((g) => g.claimKey.split('.').length < 3) && (
                    <Chip size="small" color="warning" label="includes wildcards" />
                  )}
                  {effective !== null && (effective.synthesizedClaims ?? []).length > 0 && (
                    <Chip
                      size="small"
                      color="warning"
                      label="synthesized wildcards"
                      title="complete leaf grants collapse into wildcard claims at token mint — they cover actions deployed later"
                    />
                  )}
                </h4>
                {effective !== null && (effective.synthesizedClaims ?? []).length > 0 && (
                  <Alert severity="warning">
                    Across all held grants, these leaf grants reduce to wildcards{' '}
                    {effective.synthesizedClaims!.map((k) => (
                      <code key={k} className="kbd kbd-sm mx-0.5">
                        {k}
                      </code>
                    ))}
                    <br />
                    When a token carrying this namespace is minted, it gets the wildcard, which also covers
                    actions deployed later. The preview is user-wide — membership and the token's audience/
                    requested scopes decide what actually travels. Grant the stored leaves individually
                    (leave one action out) if you do not want wildcard coverage.
                  </Alert>
                )}
                {effective === null ? (
                  <div className="flex justify-center py-8" aria-label="loading">
                    <CircularProgress size={20} />
                  </div>
                ) : grants.length === 0 ? (
                  <p className="hint">no grants — this user has no claims at their next token</p>
                ) : (
                  <Paper variant="outlined" sx={{ overflow: 'hidden' }}>
                    <TableContainer>
                      <Table size="small">
                        <TableHead>
                          <TableRow>
                            <TableCell>Claim</TableCell>
                            <TableCell>Source</TableCell>
                            <TableCell>Catalog</TableCell>
                            <TableCell>Granted by</TableCell>
                          </TableRow>
                        </TableHead>
                        <TableBody>
                          {grants.map((g) => (
                            <TableRow key={`${g.sourceType}:${g.sourceId}:${g.claimKey}`}>
                              <TableCell>
                                <code className="kbd kbd-sm">{g.claimKey}</code>
                                {g.claimKey.split('.').length < 3 && (
                                  <span className="hint"> · wildcard (covers future actions)</span>
                                )}
                              </TableCell>
                              <TableCell>
                                {/* label carries the title so the text node
                                    itself owns the tooltip (tests assert
                                    title on the rendered text element) */}
                                <Chip
                                  size="small"
                                  color={PROV_TONE[g.provenance] ?? 'default'}
                                  label={
                                    <span
                                      title={
                                        g.provenance === 'broker'
                                          ? `${g.grantedBy} — recorded before the console-only grant policy; services can no longer grant claims`
                                          : g.provenance === 'role'
                                            ? `${g.sourceName} — role source`
                                            : g.sourceType === 'group-claim' || g.sourceType === 'group-role'
                                              ? `${g.sourceName} — group source`
                                              : `${g.grantedBy} — direct user grant`
                                      }
                                    >
                                      {g.sourceType === 'group-claim' || g.sourceType === 'group-role'
                                        ? g.sourceName
                                        : g.provenance === 'broker'
                                          ? 'service (legacy)'
                                          : g.provenance === 'role'
                                            ? g.sourceName
                                            : 'admin'}
                                    </span>
                                  }
                                />
                              </TableCell>
                              <TableCell>
                                {g.claimKey.split('.').length < 3 ? (
                                  <span className="hint">n/a (namespace)</span>
                                ) : (
                                  <Chip size="small" color={CATALOG_TONE[g.catalogStatus] ?? 'default'} label={g.catalogStatus} />
                                )}
                              </TableCell>
                              <TableCell className="hint">{g.reason ?? '—'}</TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </TableContainer>
                  </Paper>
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
