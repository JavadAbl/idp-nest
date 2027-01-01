# 03 — Identity Sources

We serve two kinds of users: **domain users** (live in Windows Active Directory) and **local/custom users** (created by IdP admins for people outside the domain — contractors, partners, etc.). The core idea: **one canonical user table, multiple identity sources behind it**. AD is just one way to prove who you are; the IdP mints the identity either way.

## Identity source abstraction

Every source implements the same interface, so future sources (Google, SAML partner IdP, MFA step-up) plug in without touching the resolver or the OIDC layer:

```typescript
// src/modules/identity/contracts/identity-source.contract.ts (planned)
export interface IdentitySourceResult {
  externalId: string;      // AD objectSid | local user id
  username: string;
  email?: string;
  displayName?: string;
  groups?: string[];       // AD memberOf / local groups
}

export abstract class IdentitySourceContract {
  abstract readonly source: 'ad' | 'local';        // future: 'google' | ...
  abstract authenticate(username: string, password: string): Promise<IdentitySourceResult | null>;
}
```

### AD source (`ldapts`)

- Connect **LDAPS (636) with certificate validation**; never plain LDAP.
- Bind with UPN: `${username}@corp.local` — AD itself verifies the password; the IdP never sees or stores it.
- On success, search the user's attributes: `objectSid` (stable identifier), `mail`, `displayName`, `memberOf`.
- **AD's own lockout policy is the brute-force protection** for these accounts; we add login-page rate limiting in front (see [08](./08-security-considerations.md)).

### Local source

- Credentials stored as **argon2id** hashes in `local_credentials`; no plaintext anywhere; no admin "view password".
- Admin flows: create user with a permanent initial password, edit profile, disable/enable, change password (permanent until the next change). There is **no** forced first-login password change.
- Trusted clients may create local users bound to their own namespace and change the password of local users holding their namespace (see [14 §3](./14-external-client-integration.md#3-service-api-svcme)).
- Lockout is **our** responsibility (AD does not cover these accounts): `failed_attempts` + `locked_until` + exponential backoff, mirroring the AD policy so both account types feel the same.

## Canonical user model

Bindings (claims, sessions) attach to the canonical user, never directly to "an AD account" or "a local account":

```prisma
model User {
  id          String  @id @default(uuid())   // becomes the JWT "sub"
  source      String                         // 'ad' | 'local'
  externalId  String?  @unique               // AD objectSid; null for local
  username    String   @unique
  email       String?
  displayName String?
  status      String   @default("active")    // active | disabled
  createdBy   String?                        // admin user id, for local users

  @@unique([source, externalId])
}
```

- AD bind succeeds → IdP does **get-or-create** on `(source='ad', externalId=objectSid)`.
- Admin creates a local user → same table, `source='local'`.
- JWT `sub` is the canonical UUID in both cases; **downstream services and the claims broker never know or care which source a user came from**. (An optional `auth_source` claim exists for audit only — never for authorization decisions.)
- `objectSid`, not the username, is the AD key: usernames get recycled; SIDs do not.
  `objectSid` arrives as a **binary** LDAP attribute and is decoded by
  `src/common/utils/sid.ts` — `String(buffer)` would produce garbage and break
  the uniqueness key.

## Directory import & sync

JIT alone means the admin console only ever sees users who have already
logged in, so claims cannot be pre-assigned to a new hire or a whole
department. `AdSyncService` (`src/modules/identity/services/`) imports the
directory:

| Endpoint (AdminGuard, `idp.admin.users`) | Purpose |
| --- | --- |
| `POST /api/ad/sync` | Import now. 409 while another run is in flight. |
| `GET /api/ad/sync/status` | Last 10 `AdSyncRun` rows + `running` flag + `adUsers` count |
| `GET /api/ad/directory` | Live preview of the DC listing — writes nothing |

Triggering: manual from the console ("Sync from AD"), plus optional
`AD_SYNC_INTERVAL_MINUTES` (0 = off) and `AD_SYNC_ON_STARTUP=true`. The
service uses a `setInterval` in `onModuleInit` (no scheduler dependency exists
in the IdP) and is skipped entirely while `IDENTITY_DEV_MODE=true`.

**Two independent state columns.** Authorization asks two questions:

```
User.status     -- the admin's intent inside the IdP   ('active' | 'disabled')
User.adEnabled  -- what the directory said last sync   (false = disabled or gone)
```

A login (and token/userinfo issuance) requires **both**: if either the IdP
status is disabled or the directory reports the account disabled, the user is
refused. Keeping them separate is what lets an admin
disable an AD user without the next sync flipping them back on, and lets AD
disable an account without erasing the admin's grants.

On top of those two account-level flags, each `UserNamespace` membership has
its own `status` (`active` | `disabled`, docs/06): a user disabled in one
namespace still logs in and carries claims in the others; disabling every held
namespace makes the user behave like a globally disabled account. Global /
AD disable always wins over a namespace re-activation.

**Never destructive.** The sync creates and updates; it never deletes.
An account that is disabled in AD flips `adEnabled=false` in the same run.
An account that disappeared from the directory is flipped by a sweep over
rows whose `adSyncedAt` predates the run — which is also why a JIT-created
user (adSyncedAt null) is deliberately exempt until a sync has actually seen
them: a mis-scoped service-account search must not disable someone who can
still authenticate. Grants, sessions and audit history always survive.

**Imports grant nothing.** The sync never writes a `Grant`; provisioning and
authorization stay separate actions. A username collision with an existing
local user is counted in `skipped` and reported, never auto-merged.

**Re-keying a recreated account.** If a username arrives under a different
`objectSid` and the old SID is gone from the directory, the AD account was
deleted and recreated (routine when a dev DC is rebuilt: `down -v` provisions
a new domain, so every SID changes). The sync updates the existing row's
`externalId` in place — counted as `rebound` — rather than tripping the
username unique constraint. The row id is the JWT `sub`, so grants and
sessions survive. A same-name collision against a **local** user is still
reported and skipped: merging those is an admin decision, not a sync one.

**Pre-assigning claims.** Once imported and assigned a namespace, a user can
receive a complete direct claim pattern before their first login with
`PUT /api/users/:userId/claims/direct/:namespace`. The write replaces only
that user's direct source in that namespace. Role and group claims remain
independent, and token minting unions all active sources. The Users page's
bulk action applies the same direct-pattern write to each selected user;
there is no shared bulk-claims endpoint.

**Required service account.** `listUsers()` binds as
`LDAP_BIND_DN`/`LDAP_BIND_PASSWORD` (the login path binds as the user
themselves and never touches these). Dev DCs with a self-signed certificate
need `LDAP_TLS_INSECURE_SKIP_VERIFY=true`; that flag is refused when
`NODE_ENV=production`.

## Login resolution — who authenticates a typed username?

Strategy (recommended): **local-first lookup, AD fallback**, keeping the single one-form login page:

```typescript
// src/modules/identity/services/identity-resolver.service.ts (planned)
@Injectable()
export class IdentityResolverService {
  constructor(
    private readonly localSource: LocalIdentitySource,
    private readonly adSource: AdIdentitySource,
    private readonly usersService: UsersService,
  ) {}

  async authenticate(username: string, password: string) {
    const localUser = await this.usersService.findLocalByUsername(username);
    if (localUser) {
      const ok = await this.localSource.verify(localUser, password);
      return ok ? this.usersService.ensureCanonical(localUser) : null;
    }
    const adIdentity = await this.adSource.authenticate(username, password);
    return adIdentity ? this.usersService.ensureCanonicalFromAd(adIdentity) : null;
  }
}
```

Alternatives considered:

| Strategy | Verdict |
| --- | --- |
| Local-first lookup, AD fallback | ✅ chosen — simple, predictable, single form |
| Domain suffix routing (`user@corp.local` → AD) | viable later as a fast-path; annoying as the default |
| Per-client home realm (client config says which source) | useful for contractor-only portals later |

## Rules that keep mixed sources safe

1. **Lockout asymmetry** — AD locks out on its own policy; local users need our own lockout columns. Both must feel identical to an attacker (same counters, same backoff).
2. **No blind AD fallback on wrong passwords** — try AD only when the username is *not* a known local user; otherwise typo'd local passwords become failed AD binds, polluting AD lockout counters and audit logs.
3. **Password hygiene is our job for locals** — argon2id, minimum-length policy, permanent passwords until an admin changes them.
4. **Admin UI permissions differ by source** — profile and password edits exist only for `source='local'`; AD-sourced accounts are read-only for profile/password (managed in AD) and can only be disabled/enabled in the IdP. Status is ANDed with the directory state: either flag disabled blocks login.
5. **Trusted clients are namespace-bound** — a trusted client may create a local user (which gets exactly the client's `serviceNamespace`) and change a local user's password only if that user holds the client's namespace; no other user fields are editable by clients, and namespaces after creation are console-only.
5. **Same person in both sources** — we ship without identity linking, but keep the model ready (`identity_links` table later). Retrofitting linking later is painful; leaving room now is cheap.

## Future: Kerberos desktop SSO

Domain users on domain-joined machines can eventually skip the login page entirely: accept SPNEGO/Kerberos on the login route (Negotiate against the AD KDC), falling back to the form. The login page remains for local users and non-domain browsers. Not in the first release; the AD source is the natural place to add it.
