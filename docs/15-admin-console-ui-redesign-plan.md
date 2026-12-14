# 15 — Admin Console UI Redesign Plan (Pro Admin Dashboard)

Planning doc, branch `feature/admin-console-ui-redesign`, forked from `dev` (2026-12-14). Target: rebuild the admin console's **presentation layer** into a professional admin dashboard — sidebar navigation, data-dense tables, dashboard overview, polished forms, consistent design tokens — without changing the API contracts, the claim-based navigation semantics, or the existing test contracts.

> **Status: IMPLEMENTED (2026-12-14)** — all phases shipped on this branch, one commit per phase, each landing with the full admin-web suite green (102/102). See the "Console UI redesign" section in [10-implementation-status.md](./10-implementation-status.md) for what shipped per phase. This doc is kept as the design record.

## 1. Where the console stands today

- **Stack**: React 19 + react-router-dom 7, Vite 6, **Tailwind CSS 4 + daisyUI 5** (`@plugin 'daisyui'`, light theme only), `lucide-react` icons. Pure API client — every management action goes through `/api` (`src/api/client.ts`, OpenAPI-generated types). No state library; each page fetches its own data with `useState`/`useEffect`.
- **Shell** (`src/App.tsx`): a daisyUI `drawer` with a `w-64` dark sidebar, `menu-sm` text links (no icons, no grouping), the admin's `sub` printed raw, and a Sign out button. Mobile: checkbox-hack drawer with hamburger top bar.
- **Navigation hides by claim** (prefix-covers semantics mirroring `hasClaim()` in `claims.ts`): sections whose `idp.admin.*` claim is missing from the token are hidden. This is a **hard contract** — the redesign must keep it.
- **Pages** (8 + Login): Users (832 lines, list + detail drawer, server-side pagination + search + AD source filter), Clients (377), Scopes (240), Bundles (397), Sessions (243), Security (215), Tokens (244), Claim Catalog + ClaimBuilderDialog (445 + 289). Heavy pages are functional but visually plain: daisyUI cards, `table` markup, `badge` tone maps, hand-rolled `.field` form classes in `styles.css`.
- **Shared components**: `Modal`, `Toasts` (`z-[1000]` fixed layer, `toast` classes asserted in tests), `ClaimTreePicker`, `NamespacePicker`.
- **Tests** pin the UI: every page has a `.test.tsx` plus `Tokens.visual.test.tsx`; `Security.test.tsx` asserts on `alert-row`, `Users.test.tsx` is 555 lines, `styles.css` comments name test contracts explicitly. **These tests are the regression net for the redesign.**

### Pain points (what "not pro" means concretely)

1. **No overview/landing**: `*` route silently renders UsersPage — an admin lands in a user table with zero orientation, no counts, no health signals.
2. **Sidebar is a flat text list**: 8 unlabeled links, no icons, no sections (Identities / Access / Security), no indication of the current environment or the admin's identity beyond a raw `sub` string.
3. **Tables are default daisyUI**: no column alignment strategy, no sticky headers, no row density control, no global search, monotonous pagination controls re-implemented per page.
4. **Forms are inconsistent**: shared `.field`/`.form-grid` classes exist but each page assembles them slightly differently; modals vary in width and action-button placement.
5. **No design tokens beyond daisyUI's theme**: spacing, radius, density, and status colors are ad-hoc per page; badge tone maps are duplicated (`PROV_TONE`, `CATALOG_TONE` in Users; similar in Catalog).
6. **No dark mode**: theme pinned to `light --default`, while the login page (server-rendered) is already dark-mode aware.
7. **No empty/loading/error states system**: each page hand-rolls its spinner/error text, so first render is often a bare table with zero explanation.
8. **No responsive story below lg**: the drawer works, but tables overflow horizontally on tablets with no strategy (no `overflow-x` wrappers, no card-collapse fallback).

## 2. Goals & non-goals

**Goals**

- G1 — A professional dashboard shell: grouped + iconified sidebar, sticky topbar (breadcrumb + environment badge + admin menu), collapsible sidebar, polished mobile drawer.
- G2 — A **Dashboard overview page** (new route `/`): identity, access, and security at a glance — counts, recent activity, session health, audit alerts — replacing the silent UsersPage fallback for `*`.
- G3 — A unified **data-table layer** (`DataTable` component): consistent header/density/pagination/empty/loading/error states, sticky header, row hover, optional row actions column.
- G4 — A unified **form system** (`FormField`, `FormGrid`, `FormActions` + one Modal recipe): consistent label/help/error layout, disabled-during-submit behavior, consistent action placement.
- G5 — **Design tokens layer** on top of daisyUI's theme (status colors, spacing scale, radii, typography scale) + optional dark theme behind a toggle, keeping semantic class names the tests rely on.
- G6 — Visual polish with substance: page headers with title + description + primary action, consistent badge/status vocabulary, icon usage via the existing `lucide-react`.

**Non-goals (explicitly out of scope)**

- No changes to the API, the OpenAPI client, or backend behavior.
- No new management capabilities — every screen keeps its current feature set; this is presentation-only.
- No state management library (Redux/Zustand/TanStack Query) — pages keep local state; a shared `useApi` hook for loading/error state is enough.
- No claim model or navigation-visibility changes (`prefix-covers` semantics and route-level hiding stay byte-for-byte).
- No i18n, no theming marketplace, no charting library (the dashboard uses simple CSS/SVG sparklines and count cards only).

## 3. Target architecture (all inside `apps/admin-web`)

```
src/
├── App.tsx                      # shell: Sidebar + Topbar + <Routes>; claim-gated nav (unchanged semantics)
├── api/                         # unchanged
├── auth/                        # unchanged
├── components/
│   ├── DataTable.tsx            # the one table: columns def, density, sticky header, pagination, states
│   ├── EmptyState.tsx           # icon + title + hint, shared by all pages
│   ├── PageHeader.tsx           # h1 + description + actions slot
│   ├── StatCard.tsx             # dashboard count cards
│   ├── StatusBadge.tsx           # one status→tone vocabulary (replaces per-page tone maps)
│   ├── FormField.tsx / FormGrid.tsx / FormActions.tsx
│   ├── Modal.tsx                # keeps API; gains size variants (sm/md/lg) + consistent footer
│   ├── Toasts.tsx               # keeps classes; restyle only
│   ├── ClaimTreePicker.tsx      # restyle only (behavior contract in tests)
│   └── Sidebar.tsx / Topbar.tsx # extracted from App.tsx
├── hooks/
│   └── useApi.ts                # tiny data-fetch hook: loading/error/refresh, used by all pages
├── pages/
│   ├── Dashboard.tsx            # NEW — overview (§4)
│   ├── Users.tsx … Tokens.tsx   # same features, rebuilt on DataTable + form system
│   └── catalog/…
└── styles.css                   # tokens section (§5) + legacy semantic classes (kept for tests)
```

**Sidebar design** (G1): grouped sections with `lucide-react` icons —

- **Overview**: Dashboard (`LayoutDashboard`)
- **Identities**: Users (`Users`), Sessions (`MonitorDot` / `HardDrive`)
- **Access**: Clients (`KeyRound`), Scopes (`ShieldCheck`), Bundles (`Package`), Claim catalog (`ListTree`)
- **Security**: Security audit (`ShieldAlert`), Tokens (`Fingerprint`)

Nav items stay claim-gated exactly as today (`has('idp.admin.users')` etc.); the sidebar footer shows the admin's `sub`, environment badge, and Sign out. Sidebar collapses to icon-rail on md, drawer on mobile (replacing the checkbox hack with the same daisyUI drawer but with proper focus management and visible focus states).

**Topbar** (G1): page breadcrumb (static map route→section), global search affordance (routes to the Users page with `?search=` prefilled — no backend change), admin avatar menu (sub + sign out), dark-mode toggle (G5).

## 4. Dashboard overview page (new)

Route `/`, claim-aware:

- **Stat cards row** (each hidden if its claim is missing, mirroring the sidebar rule):
  - Users (total, AD vs local split, locked-out count) — `idp.admin.users`
  - Active sessions (live registry count) — `idp.admin.sessions`
  - OIDC clients + scopes count — `idp.admin.clients`
  - Catalog entries (approved / pending / retired) — `idp.admin.claims`
- **Security attention strip**: count of `alert-row`-grade findings (lockouts, token-family revocations, backchannel logout failures) lifted from the Security page's data, linking to `/security` — gives the "pro dashboard" its operational pulse without a new API.
- **Recent activity**: latest broker events / audit trail entries (already exposed by the Security page's APIs) in a compact timeline.
- All endpoints already exist (the pages call them today); the dashboard only **composes** existing GETs. If a given GET 403s for this admin, the card is hidden — same rule as nav.

## 5. Design tokens & theming (G5)

Add a tokens layer in `styles.css` on top of daisyUI:

- **Status vocabulary** (single source of truth, consumed by `StatusBadge`): `success` (approved/active), `warning` (pending/broker/locked), `error` (retired/alert), `neutral` (absent/disabled) — replacing the per-page `*_TONE` maps.
- **Spacing/density**: `--row-h` (table row height: sm 36 / md 44 px), consistent card padding (24px), section gap (24px), so tables across pages breathe identically.
- **Typography scale**: 12/13/14/16/20/24px named steps; tabular figures (`font-variant-numeric: tabular-nums`) for count columns and IDs.
- **Radii**: 10px cards, 8px inputs/badges, 999 pills.
- **Dark theme**: enable daisyUI's `dark` theme + a `data-theme` toggle in the topbar persisted to `localStorage`, defaulting to `prefers-color-scheme`. All colors flow through daisyUI semantic vars, so pages never hardcode raw colors.
- **Legacy class contract**: `.meta/.hint/.error/.ok/.field*/.form-*/.check-row/.alert-row/.toasts/.toast*` stay in the file (tests assert on them); the tokens layer only adds, never renames.

## 6. Per-page conversion plan (order matters)

| # | Page | Redesign work | Risk |
| --- | --- | --- | --- |
| 1 | Shell (App→Sidebar/Topbar) | Extract components, grouped nav, icons, dark toggle; keep drawer id + claim gating | Low — App has no dedicated test, nav contracts live in page tests |
| 2 | Dashboard (new) | Build on existing GETs; claim-aware cards | Low — new code, new test |
| 3 | Security | DataTable + `alert-row` styling preserved (class stays), StatusBadge | Low — smallest data page, validates the table layer |
| 4 | Tokens | DataTable, mono token/IDs, tabular-nums | Low — visual test exists to catch regressions (`Tokens.visual.test.tsx`) |
| 5 | Sessions | DataTable + force-logout row actions | Medium — destructive action UX needs a confirm modal (Modal recipe's first real use) |
| 6 | Scopes | Form system conversion (name + services multi-select) | Medium — `.check-row` class is test-referenced, keep class |
| 7 | Bundles | Form + DataTable conversion | Medium |
| 8 | Clients | Secret reveal pattern, scope picker in form system, DataTable | Medium |
| 9 | Catalog + ClaimBuilderDialog | Tree restyle + dialog in Modal size system | High — largest interactive surface (734 lines), convert last |
| 10 | Users | List + drawer conversion; the drawer becomes an overlay panel variant of the shell | High — biggest page (832 lines) + 555-line test file; do last, reuse every pattern by then |

Each conversion ships as its own commit, keeps its `.test.tsx` green, and must not change selectors/labels the tests query by (roles, names, text). Where a test asserts presentation, the test is the acceptance criterion for the conversion.

## 6.5 Frontend test strategy

- **Do not rewrite the existing tests.** Every page's `.test.tsx` is the regression contract; the redesign passes them unchanged (or with minimal label-sync edits, called out per commit).
- New tests added alongside: `Dashboard.test.tsx` (claim-aware cards render/hide), `DataTable.test.tsx` (columns, empty/loading/error states, pagination), `useApi` hook test, dark-toggle behavior test.
- `Tokens.visual.test.tsx` extended to cover the DataTable restyle if it renders structure rather than pixels.
- `npm run test` (vitest) + `npm run lint` (oxlint) green is the per-commit exit criterion; final pass runs the full `npm run test:all` at the repo root.

## 7. Accessibility & responsive baseline

- Tables get `overflow-x` scroll wrappers at every breakpoint (below `sm`, wide tables scroll instead of stretching the page); on very narrow screens the action column collapses into a row-menu.
- Focus states on all interactive elements (daisyUI default is weak in places); drawer traps focus while open; `aria-current="page"` on the active nav item.
- All icon-only controls get `aria-label`s (Sign out, drawer toggle, dark toggle, row actions).
- Color is never the only status signal — badges pair tone with a text label (already true today via badge text; keep it that way).
- Contrast: daisyUI's light + dark themes both pass WCAG AA for body text; the tokens layer must not introduce raw colors that don't.

## 8. Risks & mitigations

| Risk | Mitigation |
| --- | --- |
| Tests pin current DOM structure (e.g. `alert-row`, `.check-row`, toast classes) | Class-name contracts inventoried in `styles.css` comments; keep every named class, restyle its internals only |
| Users page is 832 lines with drawer + 3 sub-panels | Convert last; by then DataTable/forms/StatusBadge are proven; split into `UsersList` + `UserDrawer` subcomponents in the same commit |
| Dashboard needs counts the current endpoints don't return in one call | Compose existing GETs client-side (they already return totals for pagination); no API changes |
| daisyUI 5 theme variables shift between versions | Pin daisyUI/Tailwind versions (already pinned in package.json); tokens layer references semantic vars only |
| Scope creep into new features | Non-goals section above; any "would be nice" goes to a follow-up list, not this branch |

## 9. Definition of done (exit criteria)

1. New shell (sidebar groups, icons, topbar, dark mode) on all routes; claim-gated nav identical to today's semantics.
2. Dashboard at `/` with claim-aware stat cards, security strip, recent activity; `*` no longer silently renders UsersPage.
3. All 8 existing pages rebuilt on DataTable + form system + PageHeader; no page hand-rolls a table or form layout anymore.
4. Full existing test suite green (`npm run test` in admin-web; `npm run test:all` at root for the final gate), plus the new tests from §6.5.
5. No API, client, or type changes (`git diff` on `src/api/` is empty).
6. Dark mode works via toggle + `prefers-color-scheme`, persisted.
7. Responsive verified at 375px, 768px, 1280px: no horizontal page overflow, tables scroll in place, drawer works on mobile.

## 10. Suggested commit sequence

1. `feat(console): design tokens + status vocabulary (styles.css tokens layer)`
2. `feat(console): sidebar + topbar shell (grouped nav, icons, dark mode)`
3. `feat(console): Dashboard overview page (claim-aware)`
4. `feat(console): DataTable + PageHeader + EmptyState + useApi`
5. `feat(console): form system (FormField/FormGrid/FormActions, modal sizes)`
6. `feat(console): convert Security + Tokens to DataTable`
7. `feat(console): convert Sessions + Scopes`
8. `feat(console): convert Bundles + Clients`
9. `feat(console): convert Catalog + ClaimBuilderDialog`
10. `feat(console): convert Users (list + drawer)`
11. `docs: README + implementation-status pointers for the console redesign`

---

*Implementation status updates for this effort will be tracked in `docs/10-implementation-status.md` as phases land, per repo convention.*
