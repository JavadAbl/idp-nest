# 06 — Data Model (Prisma)

Planned Prisma schema, mapped onto this template's Prisma 7 setup (SQL Server, generated client into `apps/idp-api/src/common/infrastructure/database/generated/prisma`). Field-level details may shift during implementation; the *entities and relations* are the design.

```prisma
generator client {
  provider     = "prisma-client"
  output       = "../src/common/infrastructure/database/generated/prisma"
  moduleFormat = "esm"
}

datasource db {
  provider = "sqlserver"
}

// ─────────────────────────────────────────────────────────────
// Identity
// ─────────────────────────────────────────────────────────────

/// Canonical user — the JWT "sub". One row per human, regardless of source.
model User {
  id          String    @id @default(uuid())
  source      String                         // 'ad' | 'local' (future: 'google' | ...)
  externalId  String?                        // AD objectSid; null for local
  username    String    @unique
  email       String?
  displayName String?
  status      String    @default("active")   // active | disabled
  createdBy   String?                        // admin user id (local users)
  createdAt   DateTime  @default(now())
  updatedAt   DateTime  @updatedAt

  localCredential LocalCredential?
  grants          Grant[]
  sessions        Session[]
  auditEvents     AuditEvent[]

  @@unique([source, externalId])
}

/// Credentials for source='local' users only. argon2id, never plaintext.
model LocalCredential {
  userId        String  @id
  passwordHash  String
  failedAttempts Int   @default(0)
  lockedUntil   DateTime?
  changedAt     DateTime @default(now())

  user User @relation(fields: [userId], references: [id])
}

// ─────────────────────────────────────────────────────────────
// Claims catalog & grants
// ─────────────────────────────────────────────────────────────

/// The action catalog published by services via the broker.
/// (service, controller) levels are implied by claim keys; one row per leaf action.
model ClaimCatalogEntry {
  id          String   @id @default(uuid())
  service     String                        // 'inventory'
  controller  String                        // 'products'
  action      String                        // 'delete'
  key         String   @unique              // 'inventory.products.delete'
  title       String?                       // human label from catalog sync
  status      String   @default("pending")  // pending | approved | retired
  syncedAt    DateTime @default(now())
  approvedBy  String?
  approvedAt  DateTime?

  grants Grant[]
}

/// Direct per-user grants. Group claim patterns live in AdGroupClaim.
model Grant {
  id         String   @id @default(uuid())
  userId     String
  claimKey   String                        // 'inventory' | 'inventory.products' | 'inventory.products.delete'
  grantedBy  String                        // admin user id | 'svc:<service>' for broker events
  reason     String?
  createdAt  DateTime @default(now())

  user   User            @relation(fields: [userId], references: [id])
  claim   ClaimCatalogEntry? @relation(fields: [claimKey], references: [key])

  @@unique([userId, claimKey])
  @@index([userId])
}

/// Roles (docs/04): a NAMED, reusable collection of claim keys bound to a
/// SINGLE stored namespace (an hr-admin role may only carry hr.* claims),
/// assigned to users or groups instead of granting each claim per user. The
/// keys UNION with other independent sources at mint time
/// (claimsGetForUser); the role is re-read at every mint, so editing its
/// membership is instantly effective for every holder — no per-user grant
/// rows exist.
/// 'hr-editor' role → [hr.employees.list, hr.employees.update] → assigned
/// to 50 users = 50 UserRole rows (not 100 Grant rows).
model Role {
  id          String       @id @default(uuid())
  name        String       @unique // 'hr-editor' — 2-50 chars, slug
  namespace   String       // remains stable when the claim pattern is empty
  description String?
  claims      RoleClaim[]
  users       UserRole[]
  createdAt   DateTime     @default(now())
  updatedAt   DateTime     @updatedAt
}

/// Role ↔ claim key membership. Validated at write time with the SAME
/// catalog rules as a direct grant (full keys must be approved leaves) —
/// a role can never smuggle in a key the grant path would reject. All
/// keys must share the role's single namespace (their first segment).
model RoleClaim {
  id        String   @id @default(uuid())
  roleId    String
  claimKey  String
  addedBy   String   @default("admin")
  createdAt DateTime @default(now())

  role Role @relation(fields: [roleId], references: [id], onDelete: Cascade)

  @@unique([roleId, claimKey])
  @@index([claimKey])
}

/// Direct user ↔ role assignment. Group role assignments live in AdGroupRole.
/// A user may hold ZERO or many direct roles; their keys union with the
/// independent direct and group sources at mint time.
model UserRole {
  id         String   @id @default(uuid())
  userId     String
  roleId     String
  assignedBy String   @default("admin") // admin sub | 'seed' (mirrors UserNamespace)
  reason     String?
  assignedAt DateTime @default(now())

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)
  role Role @relation(fields: [roleId], references: [id], onDelete: Cascade)

  @@unique([userId, roleId])
  @@index([roleId])
}

// ─────────────────────────────────────────────────────────────
// OIDC clients & sessions
// ─────────────────────────────────────────────────────────────

/// Admin-defined claim scope: a named bundle of service namespaces a client
/// may REQUEST to widen its token claims beyond its own namespace. A client
/// may hold MANY scopes (ClientScope); their namespaces UNION when more
/// than one is requested in the same token.
/// 'combined' scope → services ['hr','sales'] → a client assigned 'combined'
/// gets hr.*+sales.* claims when it asks scope=...combined; without the
/// request it gets only its own namespace's claims (the default).
model Scope {
  id          String   @id @default(uuid())
  name        String   @unique    // 'hr' — shown in the console, used in seed
  description String?
  services    ScopeService[]
  clients     ClientScope[]
  createdAt   DateTime @default(now())
}

/// Scope ↔ service namespace membership (the service side is the first
/// segment of a claim key: OidcClient.serviceNamespace, ClaimCatalogEntry.service).
model ScopeService {
  id        String @id @default(uuid())
  scopeId   String
  service   String
  @@unique([scopeId, service])
}

/// Registered relying services. oidc-provider's client metadata, persisted here.
model OidcClient {
  clientId           String   @id
  clientName         String
  redirectUris       String[]
  backchannelLogoutUri String?
  serviceNamespace   String   @unique       // 'inventory' — for broker auth & audience
  brokerKeyHash      String?                // per-service HMAC key for broker events
  scopes             ClientScope[]          // assigned claim scopes (M:N) — zero or many
  createdAt          DateTime @default(now())
}

/// Client ↔ scope assignment (M:N). Each requested assigned scope widens the
/// token's allowed namespaces by that scope's services (union across all
/// requested scopes).
model ClientScope {
  id        String     @id @default(uuid())
  clientId  String
  client    OidcClient @relation(fields: [clientId], references: [id], onDelete: Cascade)
  scopeId   String
  scope     Scope      @relation(fields: [scopeId], references: [id])
  createdAt DateTime   @default(now())

  @@unique([clientId, scopeId])
}

/// The "who's logged in" registry (see docs/05).
model Session {
  id            String    @id               // sid
  userId        String
  clientIds     String[]
  ip            String?
  userAgent     String?
  createdAt     DateTime  @default(now())
  lastRefreshAt DateTime  @default(now())
  status        String    @default("active") // active | revoked | expired
  revokedBy     String?
  revokedAt     DateTime?
  expiresAt     DateTime

  user User @relation(fields: [userId], references: [id])

  @@index([userId, status])
}

// ─────────────────────────────────────────────────────────────
// Per-namespace user activation
// ─────────────────────────────────────────────────────────────

/// User ↔ service namespace membership. A user may hold ZERO or many
/// namespaces. Besides gating login and claims, each membership carries its
/// own active/disabled status so a namespace can disable ONE user without
/// affecting the others:
///   - `status = 'disabled'` blocks login, token claims, userinfo and writes
///     for THIS namespace only;
///   - `User.status = 'disabled'` (and `adEnabled = false`) still overrides
///     every namespace — global disable always wins;
///   - if every held membership is disabled the user behaves like a globally
///     disabled user.
model UserNamespace {
  id              String    @id @default(uuid())
  userId          String
  service         String              // serviceNamespace
  assignedBy      String    @default("admin") // admin sub | 'seed' | 'group-rule' | 'svc:<clientId>'
  status          String    @default("active") // active | disabled (per namespace)
  statusUpdatedBy String?             // admin sub | 'svc:<clientId>'
  statusUpdatedAt DateTime?
  createdAt       DateTime  @default(now())

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@unique([userId, service])
  @@index([service])
}

// ─────────────────────────────────────────────────────────────
// Audit
// ─────────────────────────────────────────────────────────────

/// Append-only. Every login, failed login, grant change, revocation, broker event.
model AuditEvent {
  id         String   @id @default(uuid())
  actorId    String?                       // admin/service user, null = system
  targetUser String?
  type       String                        // 'user.login' | 'session.revoked' | ...
  detail     String                        // JSON payload
  ip         String?
  createdAt  DateTime @default(now())

  @@index([type, createdAt])
}
```

## Notes

- **Runtime state is not here.** Authorization codes, `oidc-provider` grants, rotated refresh-token families and the deny-list live in **Redis** (via an `oidc-provider` adapter); SQL Server holds only durable data. `prisma/seed.ts` seeds the two dev users (`admin`, `jdoe`) only — OIDC clients are registered through the admin console/API and are not seeded.
- **`Grant.claimKey` vs catalog FK**: grants at `service` / `service.controller` level have no catalog leaf, so the FK is optional; full-key grants resolve to catalog rows. Validation: a grant must be either a known `service`, a known `service.controller` pair, or an **approved** full key.
- **AD groups** — directory groups arrive via `memberOf` at AD login and directory sync and are persisted as last-observed membership (`UserAdGroup`). Groups are **auto-provisioned** (`AdGroup` rows, matched by lowercased CN) as soon as they are seen in login or sync `memberOf` — no manual add; admins edit `AdGroupNamespace`, `AdGroupRole`, and `AdGroupClaim` source rows plus the group's active/disabled state. Group role and claim rules are read for current members at token mint; they are never copied into `Grant` or `UserRole`. Only group-derived namespace membership is reconciled into `UserNamespace` with `assignedBy='group-rule'`. Rule edits, membership changes, and group status changes publish claims-updated events to affected users. A disabled group's rules stop applying but never block login. **Local groups** (`AdGroup.source='local'`) are created manually; their stored name always carries a ` (local)` postfix (e.g. `Contractors (local)`) so the unique `groupKey` can never collide with an AD group's CN. Their membership lives in `LocalGroupMember` (separate from `UserAdGroup`, so directory sync never touches it). AD-provisioned groups cannot be deleted (disable instead).
- **Claim source pattern writes** — direct user grants, role claims, and group claims are each replaced with a full `PUT` for one source. Each write validates and removes descendants covered by an explicit ancestor in that same source. Complete leaf sets stay intact and may reduce to a wildcard only after all user sources are unioned at token mint.
- **SQL Server** — the schema targets `sqlserver` via `@prisma/adapter-mssql`; list-like fields (redirect URIs, client IDs, JSON blobs) are stored as `NVARCHAR` JSON strings, all string columns carry explicit `@db.NVarChar` lengths, and the `(source, externalId)` unique index is filtered to `externalId IS NOT NULL` so multiple local users (NULL `externalId`) coexist.
- Migrations: `prisma migrate dev` for dev; prod migration strategy follows the template's `docker-entrypoint.sh` flow.
