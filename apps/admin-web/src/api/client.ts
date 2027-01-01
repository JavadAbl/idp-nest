/**
 * Thin fetch wrapper for the IdP admin API (prefix /api, JSON everywhere).
 *
 * Auth: the auth context installs the Bearer via setBearer() (memory +
 * localStorage) and registers a logout callback. A 401 on a request that
 * carried a bearer clears the token and fires that callback, so the console
 * drops to the login page instead of retrying without an Authorization
 * header. Callers still see the ApiError.
 *
 * Shapes verified against the live API (smoke run 2026-11-29): list
 * endpoints return { totalCount, items } (or bare arrays), sessions/online
 * groups by user, grants take claimKey, and the catalog only accepts full
 * three-part keys as leaves.
 */

export class ApiError extends Error {
  constructor(
    public status: number,
    public override message: string,
  ) {
    super(message);
  }
}

const BASE = import.meta.env.VITE_API_BASE ?? '/api';

/** Injected by the auth layer after login — avoids a circular import. */
let bearer: string | null = null;
export function setBearer(token: string | null): void {
  bearer = token;
  if (token) localStorage.setItem('idp-admin.token', token);
  else localStorage.removeItem('idp-admin.token');
}

/**
 * Fired when a request that CARRIED a bearer is answered 401. Clearing
 * storage alone is not enough: the auth context keeps the token in React
 * state, so the console would keep rendering guarded pages and every later
 * request would go out WITHOUT an Authorization header — which the guard
 * reports as 'missing bearer token'. The auth layer registers its logout
 * here so a rejected token lands on the login page in the same load.
 *
 * There is deliberately no restoreBearer(): the auth context reads
 * localStorage itself (it needs the claims and exp anyway) and calls
 * setBearer before the first render, so the header state and React state
 * can never disagree.
 */
let onUnauthorized: (() => void) | null = null;
export function setUnauthorizedHandler(handler: (() => void) | null): void {
  onUnauthorized = handler;
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const sentBearer = bearer;
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  // Only an AUTHENTICATED request rejecting its token means the session is
  // gone (expired / revoked). A 401 from the login form is bad credentials.
  if (res.status === 401 && sentBearer) {
    setBearer(null);
    onUnauthorized?.();
  }
  const text = await res.text();
  const json = text ? (JSON.parse(text) as unknown) : null;
  if (!res.ok) {
    const msg =
      json && typeof json === 'object' && 'message' in json
        ? String((json as { message: unknown }).message)
        : `${res.status} ${res.statusText}`;
    throw new ApiError(res.status, msg);
  }
  return json as T;
}

type GetManyEnvelope<T> = { totalCount: number; items: T[] };
async function requestAll<T>(path: string): Promise<T[]> {
  const items: T[] = [];
  let page = 1;
  while (true) {
    const result = await request<T[] | GetManyEnvelope<T>>('GET', `${path}?page=${page}&pageSize=100`);
    if (Array.isArray(result)) return result;
    items.push(...result.items);
    if (items.length >= result.totalCount || result.items.length === 0) return items;
    page += 1;
  }
}

// ── shapes (verified against the running IdP) ──

export interface AdminUser {
  id: string;
  source: string;
  /** AD objectSid (textual) for source='ad'; null/absent for local users. */
  externalId?: string | null;
  username: string;
  email: string | null;
  displayName: string | null;
  status: string;
  /** Directory state from the last AD sync (always true for local users). */
  adEnabled?: boolean;
  adSyncedAt?: string | null;
  createdAt: string;
  /** Namespace memberships the user holds (docs/06): membership gates
   *  client login and claim grants; role assignment additionally requires
   *  the role's namespace to be held (evaluated from this list). */
  namespaces?: string[];
  /** Per-namespace activation status ('active' | 'disabled') keyed by
   *  namespace. A disabled membership blocks that namespace only; global
   *  status still overrides all of them (docs/06). */
  namespaceStatuses?: Record<string, string>;
}

export interface UserPage {
  totalCount: number;
  items: AdminUser[];
}

/** A user's namespace memberships (docs/06): zero or many service
 * namespaces; membership gates client login and claim grants. */
export interface UserNamespaceRow {
  service: string;
  assignedBy: string;
  assignedAt: string;
  /** Per-namespace activation status. */
  status: string;
  statusUpdatedBy: string | null;
  statusUpdatedAt: string | null;
}

export interface UserNamespacesView {
  userId: string;
  namespaces: string[];
  rows: UserNamespaceRow[];
}

export interface SetNamespacesResult {
  userId: string;
  added: string[];
  removed: string[];
  kept: string[];
  namespaces: string[];
}

/** Registered OIDC client (GET /Clients — never carries the secret). */
export interface OidcClientView {
  id: string;
  clientId: string;
  clientName: string;
  redirectUris: string[];
  postLogoutRedirectUris: string[];
  backchannelLogoutUris: string[];
  serviceNamespace: string;
  /** Console-granted trust (docs/06): trusted clients may set their related
   *  users' claims directly through the /svc API. */
  trusted: boolean;
  /** Assigned claim scopes (M:N): each one the client REQUESTS widens its
   *  token claims by that scope's services (union across requested scopes). */
  scopeIds: string[];
  scopeNames: string[];
  createdAt: string;
}

/** A service namespace known to the IdP (client namespaces ∪ catalog services). */
export interface NamespaceView {
  service: string;
  clients: string[];
  inCatalog: boolean;
}

/** Claim scope: a named bundle of service namespaces. Assigned to zero or
 * many clients (M:N); a client may request any assigned scope by name to
 * widen its token claims by that scope's services. */
export interface ScopeView {
  id: string;
  name: string;
  description: string | null;
  services: string[];
  clientIds: string[];
  createdAt: string;
}

/** Role (docs/04): a named, reusable collection of claim keys bound to a
 * SINGLE namespace — every key's first segment (an hr-admin role can only
 * carry hr.* claims). Assigned to many users so each holder's tokens carry
 * the role's keys (union with direct grants at mint time) — no per-user
 * grant rows. A user may hold zero or many roles. */
export interface RoleView {
  id: string;
  name: string;
  /** Namespace owner stored independently of the claim pattern. */
  namespace: string;
  description: string | null;
  claims: string[];
  userCount: number;
  createdAt: string;
  updatedAt: string;
}

/** Assign/unassign result — mirrors BulkGrantResult's contract, plus the
 *  ids that actually got the role (the UI marks them as holders). */
export interface RoleAssignResult {
  assigned: number;
  assignedIds: string[];
  skipped: Array<{ userId: string; reason: string }>;
}

/** A role a user holds, with its claim keys (the user drawer view). */
export interface UserRoleRow {
  id: string;
  name: string;
  namespace: string;
  claims: string[];
}

/** create / rotate-secret response — the only place a secret ever appears. */
export interface ClientSecretView {
  id: string;
  clientId: string;
  clientSecret: string;
  /** Present only on create: the generated HMAC key for broker events. */
  brokerKey?: string;
}

export interface ClientBrokerKeyView {
  id: string;
  clientId: string;
  brokerKey: string;
}

export interface SessionRow {
  id: string;
  userId: string;
  status: string;
  ip: string | null;
  /** API's describeDevice(): parsed UA, NOT a plain string. */
  device: { browser: string; os: string } | null;
  userAgent: string | null;
  clientIds: string[];
  createdAt: string;
  expiresAt: string | null;
  lastRefreshAt: string | null;
  revokedAt: string | null;
  revokedBy: string | null;
}

/** sessions/online groups by user. */
export interface OnlineUserGroup {
  userId: string;
  username: string;
  displayName: string | null;
  sessionCount: number;
  lastActivityAt: string | null;
  sessions: SessionRow[];
}

export interface SecurityEvent {
  id: string;
  type: string;
  userId: string | null;
  username: string | null;
  ip: string | null;
  detail: string; // JSON-encoded string on the wire
  createdAt: string;
}

/** One service node of the catalog tree (approved leaves only). */
export interface CatalogService {
  service: string;
  controllers: Array<{
    controller: string;
    /** `source`: 'broker' = declared by the client's sync, 'admin'/'seed' = registered by hand. */
    actions: Array<{ action: string; source: string; title: string | null }>;
  }>;
}

/** One directory import run (POST /api/ad/sync, GET /api/ad/sync/status). */
export interface AdSyncRun {
  id: string;
  trigger: 'manual' | 'schedule' | 'startup';
  status: 'running' | 'success' | 'failed';
  startedAt: string;
  finishedAt: string | null;
  created: number;
  updated: number;
  disabled: number;
  reenabled: number;
  rebound: number;
  groupsUpdated: number;
  groupsCreated: number;
  skipped: number;
  error: string | null;
}

export interface AdSyncStatus {
  running: boolean;
  adUsers: number;
  runs: AdSyncRun[];
}

export interface AdSyncSummary {
  runId: string;
  trigger: string;
  created: number;
  updated: number;
  disabled: number;
  reenabled: number;
  rebound: number;
  groupsUpdated: number;
  groupsCreated: number;
  skipped: number;
  skippedReasons: Array<{ username: string; reason: string }>;
  totalInDirectory: number;
  durationMs: number;
}

/** Effective-permissions view: a grant with provenance + catalog status. */
export interface EffectiveGrant {
  claimKey: string;
  grantedBy: string;
  sourceType: 'direct' | 'role' | 'group-claim' | 'group-role';
  sourceId: string;
  sourceName: string;
  reason: string | null;
  createdAt: string;
  /**
   * 'broker' is LEGACY: services used to grant claims via
   * iam.user.claims.granted. That event is now denied — grants are made in
   * this console (or by AD group rules at login). Rows with this provenance
   * predate the policy and are kept for audit; review them, don't reproduce.
   */
  provenance: 'admin' | 'group-rule' | 'broker' | 'role';
  catalogStatus: 'approved' | 'pending' | 'retired' | 'absent';
}

export interface EffectiveClaimsView {
  user: { id: string; username: string; source: string; status: string } | null;
  /** Normalized direct grants across namespaces, independent of other sources. */
  directClaims: string[];
  grants: EffectiveGrant[];
  /**
   * User-wide canonical reduced union of all held grants (complete
   * controllers collapse to service.controller, complete services to
   * service). NOT a next-token preview — minting further filters by active
   * namespace membership and the token's audience/requested scopes. Absent on
   * older API responses.
   */
  reducedClaims?: string[];
  /**
   * reducedClaims that are NOT stored verbatim — wildcards synthesized from
   * complete leaf coverage. They cover actions deployed later, when a token
   * carrying that namespace is minted.
   */
  synthesizedClaims?: string[];
}

/** Configured AD group with what its members inherit (GET /ad-groups). */
export interface AdGroupRoleRef {
  id: string;
  name: string;
  namespace: string;
}

export interface AdGroupView {
  id: string;
  groupKey: string;
  groupName: string; // AD CN or local name (' (local)' postfix)
  source: 'ad' | 'local';
  status: 'active' | 'disabled';
  namespaces: string[];
  roles: AdGroupRoleRef[];
  claims: string[];
  memberCount: number;
  updatedAt: string;
}

export interface AdGroupList {
  groups: AdGroupView[];
  totalCount: number;
}

export interface AdGroupMember {
  id: string;
  username: string;
  displayName: string | null;
  email: string | null;
  status: string;
  adEnabled: boolean;
  seenAt: string;
}

export interface AdGroupMembersView {
  groupId: string;
  groupKey: string;
  groupName: string;
  source: 'ad' | 'local';
  members: AdGroupMember[];
}

/** Effective token lifetimes in SECONDS (GET/PUT /tokens/settings).
 *  source: 'env' = boot defaults in effect, 'db' = console override. */
export interface TokenSettingsView {
  accessTtl: number;
  refreshTtl: number;
  sessionTtl: number;
  source: 'env' | 'db';
  updatedAt: string | null;
  updatedBy: string | null;
}

/** Logout flow (GET/PUT /logout/settings):
 *  - 'choice'   — confirmation page offers "sign out of everything" and
 *                 "stay signed in" (drops only the requesting client's grant)
 *  - 'all-apps' — sign-out is unconditional; a valid id_token_hint skips the
 *                 click and the user just sees a brief "please wait" hop */
export type LogoutMode = 'choice' | 'all-apps';

export interface LogoutSettingsView {
  mode: LogoutMode;
  source: 'env' | 'db';
  updatedAt: string | null;
  updatedBy: string | null;
}

// ── API surface — maps 1:1 to the IdP controllers ──

export const api = {
  // auth — the env-admin's ONLY login (IDP_ADMIN_USERNAME/_PASSWORD on the
  // IdP; the admin is not a DB user, so this is the single auth path)
  adminLogin: (username: string, password: string) =>
    request<{ token: string }>('POST', '/auth/admin-token', { username, password }),

  // users (AdminGuard: idp.admin.users) — paged envelope
  users: (opts: { page?: number; pageSize?: number; search?: string; source?: 'ad' | 'local'; status?: 'active' | 'disabled' } = {}) => {
    const qs = new URLSearchParams();
    if (opts.page) qs.set('page', String(opts.page));
    if (opts.pageSize) qs.set('pageSize', String(opts.pageSize));
    if (opts.search?.trim()) qs.set('search', opts.search.trim());
    if (opts.source) qs.set('source', opts.source);
    if (opts.status) qs.set('status', opts.status);
    const q = qs.toString();
    return request<UserPage>('GET', `/Users${q ? `?${q}` : ''}`);
  },
  user: (id: string) => request<AdminUser>('GET', `/Users/${id}`),
  // namespace memberships (idp.admin.users) — login + claim gates (docs/06)
  userNamespaces: (id: string) => request<UserNamespacesView>('GET', `/Users/${id}/namespaces`),
  userSetNamespaces: (id: string, namespaces: string[], statuses?: Record<string, 'active' | 'disabled'>) =>
    request<SetNamespacesResult>('PATCH', `/Users/${id}/namespaces`, {
      namespaces,
      ...(statuses ? { statuses } : {}),
    }),
  userSetNamespaceStatus: (id: string, service: string, status: 'active' | 'disabled') =>
    request<{ userId: string; service: string; status: string }>(
      'PATCH',
      `/Users/${id}/namespaces/${encodeURIComponent(service)}/status`,
      { status },
    ),
  /** All known namespaces (for the assignment UI): from the clients list. */
  allNamespaces: () =>
    requestAll<OidcClientView>('/Clients').then((cs) => {
      return [...new Set(cs.map((c) => c.serviceNamespace))].sort();
    }),
  // create a local (non-AD) user — password must be 10+ chars and is
  // permanent until an admin changes it
  createUser: (payload: { username: string; password: string; email?: string; displayName?: string }) =>
    request<AdminUser>('POST', `/Users`, payload),
  // admin full edit — status applies to every source; profile fields and
  // password are local-only (AD accounts are read-only here)
  updateUser: (
    id: string,
    payload: {
      username?: string;
      email?: string | null;
      displayName?: string | null;
      status?: 'active' | 'disabled';
      password?: string;
    },
  ) => request<AdminUser>('PATCH', `/Users/${id}`, payload),

  // directory import (AdminGuard: idp.admin.users) — docs/03
  syncAd: () => request<AdSyncSummary>('POST', '/ad/sync'),
  adSyncStatus: () => request<AdSyncStatus>('GET', '/ad/sync/status'),

  // oidc clients (AdminGuard: idp.admin.clients) — the secret appears ONLY
  // in the create / rotate responses (GitHub-PAT style); list never has it
  clients: () => requestAll<OidcClientView>('/Clients'),
  createClient: (payload: { clientId: string; clientName: string; serviceNamespace: string; redirectUris: string[]; postLogoutRedirectUris?: string[]; backchannelLogoutUris?: string[]; scopeIds?: string[] }) =>
    request<ClientSecretView>('POST', '/Clients', payload),
  rotateClientSecret: (id: string) => request<ClientSecretView>('POST', `/Clients/${id}/rotate-secret`),
  rotateBrokerKey: (id: string) => request<ClientBrokerKeyView>('POST', `/Clients/${id}/rotate-broker-key`),
  updateClient: (id: string, payload: { clientName?: string; redirectUris?: string[]; postLogoutRedirectUris?: string[]; backchannelLogoutUris?: string[]; scopeIds?: string[]; trusted?: boolean }) =>
    request<void>('PATCH', `/Clients/${id}`, payload),

  // claim scopes (AdminGuard: idp.admin.clients) — a scope bundles service
  // namespaces a client may REQUEST to widen its token claims (M:N)
  scopes: () => requestAll<ScopeView>('/Scopes'),
  scopeNamespaces: () => request<NamespaceView[]>('GET', '/Scopes/namespaces'),
  createScope: (payload: { name: string; description?: string; services: string[] }) =>
    request<ScopeView>('POST', '/Scopes', payload),
  updateScope: (id: string, payload: { name?: string; description?: string | null; services?: string[] }) =>
    request<ScopeView>('PATCH', `/Scopes/${id}`, payload),
  deleteScope: (id: string) => request<void>('DELETE', `/Scopes/${id}`),

  // Replace one namespace's complete direct grant pattern.
  setDirectClaims: (userId: string, namespace: string, claimKeys: string[], expectedClaims: string[], reason = 'admin console direct grants') =>
    request<{ namespace: string; claims: string[]; added: string[]; removed: string[]; kept: string[] }>(
      'PUT', `/users/${userId}/claims/direct/${encodeURIComponent(namespace)}`, { claimKeys, expectedClaims, reason },
    ),
  effectiveClaims: (userId: string) =>
    request<EffectiveClaimsView>('GET', `/users/${userId}/claims/effective`),

  // roles (idp.admin.claims) — named reusable claim collections bound to
  // a single namespace, assigned to many users instead of per-user grants
  // (docs/04)
  roles: () => requestAll<RoleView>('/roles'),
  createRole: (payload: { name: string; claimKeys: string[]; description?: string }) =>
    request<RoleView>('POST', '/roles', payload),
  updateRole: (id: string, payload: { name?: string; description?: string | null }) =>
    request<RoleView>('PATCH', `/roles/${id}`, payload),
  setRoleClaims: (id: string, claimKeys: string[], expectedClaims: string[]) =>
    request<RoleView>('PUT', `/roles/${id}/claims`, { claimKeys, expectedClaims }),
  deleteRole: (id: string) => request<void>('DELETE', `/roles/${id}`),
  /** Assign one role to many users; per-user failures reported, not thrown. */
  assignRole: (id: string, userIds: string[], reason = 'admin console') =>
    request<RoleAssignResult>('POST', `/roles/${id}/assign`, { userIds, reason }),
  unassignRole: (id: string, userId: string) =>
    request<void>('DELETE', `/roles/${id}/assign/${userId}`),
  /** The roles a user holds, with each role's claim keys (user drawer). */
  userRoles: (userId: string) => request<UserRoleRow[]>('GET', `/roles/users/${userId}`),

  // sessions (idp.admin.sessions) — grouped by user
  onlineSessions: () => request<OnlineUserGroup[]>('GET', '/sessions/online'),
  revokeSession: (sessionId: string) => request<void>('POST', `/sessions/${sessionId}/revoke`),
  revokeAllSessions: (userId: string) => request<void>('POST', `/sessions/users/${userId}/revoke-all`),

  // claim catalog (idp.admin.claims) — tree: service → controllers → actions
  catalog: () => request<CatalogService[]>('GET', '/claims/catalog'),
  /** Only FULL keys (service.controller.action) become catalog leaves;
   *  shorter keys are rejected by the IdP — validate client-side. */
  registerCatalogEntries: (entries: Array<{ key: string; title?: string }>) =>
    request<void>('POST', '/claims/catalog', { entries }),
  retireCatalogEntry: (key: string) => request<void>('POST', `/claims/catalog/${encodeURIComponent(key)}/retire`),

  // security (idp.admin or per-route admin claims)
  securityEvents: (limit = 100) => request<SecurityEvent[]>('GET', `/security/events?limit=${limit}`),

  // groups (idp.admin — AD groups auto-provisioned from memberOf; local groups manual)
  adGroups: (opts: { page?: number; pageSize?: number } = {}) => {
    const qs = new URLSearchParams();
    if (opts.page) qs.set('page', String(opts.page));
    if (opts.pageSize) qs.set('pageSize', String(opts.pageSize));
    const q = qs.toString();
    return request<{ totalCount: number; items: AdGroupView[] }>('GET', `/ad-groups${q ? `?${q}` : ''}`).then(
      ({ items, totalCount }) => ({ groups: items, totalCount }),
    );
  },
  createLocalGroup: (groupName: string) => request<AdGroupView>('POST', '/ad-groups/local', { groupName }),
  updateAdGroup: (
    id: string,
    patch: { status?: 'active' | 'disabled'; namespaces?: string[]; roleIds?: string[] },
  ) => request<AdGroupView>('PATCH', `/ad-groups/${encodeURIComponent(id)}`, patch),
  setAdGroupClaims: (id: string, claimKeys: string[], expectedClaims: string[]) =>
    request<AdGroupView>('PUT', `/ad-groups/${encodeURIComponent(id)}/claims`, { claimKeys, expectedClaims }),
  deleteAdGroup: (id: string) => request<void>('DELETE', `/ad-groups/${encodeURIComponent(id)}`),
  adGroupMembers: (id: string) =>
    request<AdGroupMembersView>('GET', `/ad-groups/${encodeURIComponent(id)}/members`),
  addLocalGroupMember: (id: string, userId: string) =>
    request<{ groupId: string; userId: string; added: boolean }>(
      'POST',
      `/ad-groups/${encodeURIComponent(id)}/members`,
      { userId },
    ),
  removeLocalGroupMember: (id: string, userId: string) =>
    request<void>('DELETE', `/ad-groups/${encodeURIComponent(id)}/members/${encodeURIComponent(userId)}`),

  // tokens (idp.admin — full-admin token, like the security rules) —
  // runtime-editable token lifetimes; saves apply to the NEXT issued token
  tokenSettings: () => request<TokenSettingsView>('GET', '/tokens/settings'),
  updateTokenSettings: (payload: { accessTtl?: number; refreshTtl?: number; sessionTtl?: number }) =>
    request<TokenSettingsView>('PUT', '/tokens/settings', payload),
  resetTokenSettings: () => request<void>('POST', '/tokens/settings/reset'),

  // logout flow (idp.admin — full-admin token, like token settings) —
  // runtime-editable RP-initiated logout behaviour; applies to the next
  // /oidc/session/end render without a restart
  logoutSettings: () => request<LogoutSettingsView>('GET', '/logout/settings'),
  updateLogoutSettings: (payload: { mode: LogoutMode }) =>
    request<LogoutSettingsView>('PUT', '/logout/settings', payload),
};

/** The IdP's claim-key grammar: 2–3 dot-separated lowercase segments. */
export function isValidClaimKey(key: string): boolean {
  return /^[a-z0-9][a-z0-9_-]*(\.[a-z0-9][a-z0-9_-]*){1,2}$/.test(key);
}

/** One segment (service / controller / action) of a claim key. */
export function isValidClaimSegment(segment: string): boolean {
  return /^[a-z0-9][a-z0-9_-]*$/.test(segment);
}
