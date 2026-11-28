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
- Admin flows: create user with initial password, `must_change_pw = true` (forced change at first login), disable/enable, reset password.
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
3. **Password hygiene is our job for locals** — argon2id, minimum-length policy, forced first-login change, admin resets.
4. **Admin UI permissions differ by source** — password operations exist only for `source='local'`; AD-sourced accounts can be *disabled in the IdP* but never password-reset here (that's AD's job).
5. **Same person in both sources** — we ship without identity linking, but keep the model ready (`identity_links` table later). Retrofitting linking later is painful; leaving room now is cheap.

## Future: Kerberos desktop SSO

Domain users on domain-joined machines can eventually skip the login page entirely: accept SPNEGO/Kerberos on the login route (Negotiate against the AD KDC), falling back to the form. The login page remains for local users and non-domain browsers. Not in the first release; the AD source is the natural place to add it.
