# 16 — Admin Console MUI Migration Plan (daisyUI → Material UI)

Planning doc, branch `feature/admin-console-mui-redesign`, forked from `feature/admin-console-ui-redesign` at `aa01c0a` (2026-12-14). Target: replace **daisyUI 5** (on Tailwind CSS 4) with **Material UI (MUI v9 + Emotion)** as the component/design system for `apps/admin-web`, keeping the API layer, the claim-gated navigation semantics, the shared component architecture from docs/15, and the existing test contracts intact.

> **Status: COMPLETE (2026-12-14)** — all 12 phases landed on the branch, one commit per phase (`393287b` → `8d29b4f` and the phase-9 fixup `f57e7aa`), every phase with the full admin-web suite green (105/105, up from the 105/105 baseline after the plan's two approved test rewrites in ledger §4), `tsc` clean and `vite build` clean. daisyUI is fully removed (no `@plugin`, dependency uninstalled, zero daisy component classes in any `className`); the handful of ex-daisy classes the markup still references (`.kbd`, `.badge`, `details.collapse`, `.label-text`, `.alert` bases for `.error`/`.ok`/`.toast-*`) are hand-ported as plain CSS riding the bridged MUI palette vars. Phase-by-phase table in docs/10.

## 1. Where the console stands today (measured, not estimated)

- **Stack**: React 19 + react-router-dom 7, Vite 6, **Tailwind CSS 4 + daisyUI 5.8.3** (`@plugin 'daisyui'`, light default / dark `prefersdark`), `lucide-react` icons, vitest + Testing Library, oxlint. No MUI packages installed anywhere in the workspace yet.
- **daisyUI component-class usage in non-test source** (className occurrences): `btn` 85, `input` 33, `badge` 27, `card` 23, `kbd` 15, `join` 14, `loading` 7, `alert` 6, `collapse` 6, `drawer` 5, `table` 5, `stat` 5, `modal` 4, `checkbox` 4, `select` 3, `menu`/`tabs`/`toggle`/`dropdown`/`textarea` 2 each, `link`/`breadcrumbs` 1.
- **daisy color-utility usage**: 143 instances (`error` 37, `primary` 34, `base-300` 19, `base-100` 14, `warning` 9, `secondary` 7, plus `base-content/*` and others) — these ride daisy's semantic theme vars.
- **The leverage point**: docs/15 already centralized presentation into 14 shared components (`DataTable`, `Form.tsx` field/grid/actions, `Modal`, `Tabs`, `StatusBadge`, `Toasts`, `EmptyState`, `PageHeader`, `Sidebar`, `Topbar`, `ClaimTreePicker`, `NamespacePicker`, `UserDetailModal`, `BulkActionsModal`) + a token layer in `styles.css`. Converting the shared layer converts most of the console; the pages' remaining inline daisy classes (densest: Clients 31, Users 25, Bundles 21, Scopes 20, Catalog 19, Tokens 17 instances) are utilities + button/badge variants composed on top.
- **Test contracts**: 13 test files, ~2,400 LOC, overwhelmingly **role/label-based** (see §4 ledger) — this is what makes the migration safe. Class-name contracts are few and inventoried: `tr.alert-row` (Security.test, DataTable.test), `.text-base-content\/60` legend (Catalog.test:84), the `.toasts/.toast/.toast-*` layer, `.check-row`, `.field-*/.form-*/.meta/.hint/.error/.ok` (kept per styles.css contract comments).
- **Dark mode today**: `data-theme` attribute on `<html>` set from `localStorage['idp-admin-theme']` (fallback `prefers-color-scheme`), driven by the Topbar toggle.

## 2. Goals & non-goals

**Goals**

- G1 — MUI becomes the component system: buttons, inputs, selects, tables, dialogs, tabs, drawers, menus, tooltips, switches, accordions, alerts, chips, progress — all from `@mui/material`, themed to the console's current look, not the stock MUP look.
- G2 — **Visual continuity**: the console after the migration looks like the console before it (same palette hues, density, radii), because the tests and the operators' muscle memory are the product. The palette is captured from daisyUI's resolved values, not redesigned (§3).
- G3 — **Every existing test stays green** or receives a called-out, minimal sync edit (§4 ledger is the complete list; anything beyond it is a bug in the migration).
- G4 — MUI theming with light + dark schemes via MUI's CSS-variables mode, replacing daisyUI's theme vars; **Tailwind stays** for layout utilities (flex/grid/spacing/responsive), bridged onto MUI palette vars so `bg-base-100`, `text-primary`, `text-base-content/60` keep resolving (and keep following dark mode) after daisyUI is removed (§5).
- G5 — Delete daisyUI entirely (dependency, `@plugin`, and its classes from source) — no zombie CSS layer.

**Non-goals**

- No MUI X (no DataGrid/Pickers — licensing + the tests pin semantic `<table>` roles; `DataTable` stays a thin MUI Table).
- No icon-library swap: `lucide-react` stays (MUI accepts any icon set; ~60 icon imports would churn for zero test value).
- No zero-runtime/pigment-CSS experiment — plain Emotion is the boring, vitest-friendly path.
- No state-library, API, routing, or claim-gating changes; no new features (docs/15 non-goals carry over).
- No Tailwind removal: layout utilities remain; only daisy *component/color* classes are migrated.

## 3. Theme & palette strategy (G2)

1. **Capture the current palette**: before the first commit, dump daisyUI's resolved theme vars (primary/secondary/accent/neutral/info/success/warning/error, base-100/200/300, base-content + each `*-content`) from the running console via `getComputedStyle(document.documentElement)` — a one-off script whose output is committed alongside the first phase. These hex values become `theme.ts`'s `palette` entries; **no values are invented by hand**.
2. **`src/theme.ts`**: `createTheme` with the captured palette in both `colorSchemes: { light, dark }`, MUI's CSS-variables mode enabled so every color also exists as `--mui-palette-*` custom properties (exact v9 API verified against MUI docs at implementation time). Mapped tokens:
   - `primary` ← daisy primary; `error`/`warning`/`success`/`info` ← same-named daisy vars; `secondary` ← daisy secondary.
   - `background.default/paper` ← `base-100`; `divider` ← `base-300`; `text.primary/secondary/disabled` ← `base-content` at 100 %/60 %/45 %.
   - `shape.borderRadius: 8` (controls); Paper/Card override to 10 (docs/15 radii tokens survive).
   - `typography`: root 14 px (admin density; daisy's `text-sm`-led pages), `button.textTransform: 'none'` (**must** — MUI's default uppercase would visually rename every button while leaving accessible names intact, the worst kind of change), `fontFamily` inherits the existing stack.
   - Density: `MuiTableCell` size small + padding overrides to hold the `--row-h` 36 px compact contract.
3. **`main.tsx`**: wrap in `ThemeProvider` + `CssBaseline`. Keep `@import 'tailwindcss'` (Tailwind v4 puts preflight in a cascade *layer*; Emotion styles are unlayered and therefore win, so the classic Tailwind-vs-MUI reset fight does not apply — the known-damage item to watch is only double resets on `body`, which is benign duplication with CssBaseline; dropping Tailwind preflight is the fallback if a glitch shows).
4. **Dark mode**: MUI's color-scheme machinery (`useColorScheme`) replaces the manual `data-theme` writer in Topbar, **persisting under the existing key `idp-admin-theme`** so admins' stored preference survives the migration. The Topbar toggle button keeps its aria-labels.
5. **jsdom prerequisite** (MUI's `useMediaQuery` calls `window.matchMedia` unconditionally; jsdom doesn't implement it — Topbar already guards with `?.`, MUI does not): `src/test/setup.ts` gains a `window.matchMedia` stub (the standard MUI testing recipe) and, if any Popper-driven surface needs it, a `ResizeObserver` polyfill. Both are test-env-only.

## 4. Test-contract ledger (the complete risk list)

What keeps working **unchanged** (role/label/name-based, MUI satisfies them natively): `getByRole('button', …name)` (Button), `getByRole('textbox')` + `getByLabelText` (TextField wires InputLabel↔input), `getByRole('checkbox', {name: 'select jdoe'/'select all on page'})` (Checkbox renders a real input), `getByRole('tab')` + `aria-selected` (Users.test tabbed modals), `getByRole('dialog')` (Dialog), `getByRole('alert')` (Alert), row/cell/rowgroup roles (MUI Table renders semantic `<table>` markup), heading levels (h1 login / h2 page titles), `tr.closest()` row queries, toast `role='status'/'alert'` + the `.toasts` region.

The **only** mechanical sync edits (each called out in its commit, per docs/15 §6.5 convention):

| # | Contract | Files | Required change |
| --- | --- | --- | --- |
| 1 | `userEvent.selectOptions` on native `<select>` ×4 — MUI Select is `role="combobox"` + listbox, not a native select | Security.test (×2, 'filter by event type'), Catalog.test (×2, service/controller selects) | Rewrite to open-listbox-then-click-option (or `fireEvent` on the hidden input); ~6 lines each |
| 2 | `container.querySelector('select')` to index dropdowns | Catalog.test | Address by accessible label instead of element order |
| 3 | `tr.alert-row` + `.text-base-content\/60` + `.check-row` + `.field-*` class assertions | Security.test, DataTable.test, Catalog.test | None in the tests — but the migrated components must keep emitting these classes (below) |
| 4 | `window.matchMedia` | setup.ts | Add stub (§3.5) |

Class-preservation rule (from styles.css's own contract comments): the migrated components **keep emitting** `alert-row` (DataTable `rowClassName` passthrough onto `TableRow`), `check-row` (Scope assignment rows via `FormControlLabel` + className), `.toasts/.toast/.toast-*`, `.meta/.hint/.error/.ok`, `.field-*/.form-*`, and the Catalog legend keeps a `text-base-content/60`-producing utility so `Catalog.test:84` passes — restyling may change what those classes *mean*, never whether they're *on* the node.

## 5. Tailwind bridge (the 143-instance shortcut)

Keep Tailwind v4 for layout AND recolor it to MUI's palette vars so most utility usage needs zero markup edits:

```css
/* styles.css, replaces the daisy @plugin block */
@import 'tailwindcss';
@theme inline {
  --color-base-100: var(--mui-palette-background-default);
  --color-base-200: var(--mui-palette-divider);          /* was daisy base-200 */
  --color-base-300: var(--mui-palette-grey-300);
  --color-base-content: var(--mui-palette-text-primary);
  --color-primary: var(--mui-palette-primary-main);
  /* …error, warning, success, info, secondary, neutral… same pattern */
}
```

`bg-base-100`, `text-base-content/60`, `bg-error/5`, `border-primary/40` then resolve through MUI vars — `@theme inline` so utilities reference the var at runtime (and opacity modifiers compile to `color-mix`, which works on var values), which is also what makes them follow the dark scheme automatically. Caveat to verify in phase 0: if v4's `inline` mode misbehaves with var-valued tokens, fall back to plain `@theme` + explicit `:root` aliases. The end state: Tailwind owns layout + spacing + these bridged semantic colors; MUI owns components and the palette's source of truth.

## 6. Component mapping (daisyUI → MUI)

| daisyUI class(es) | MUI replacement | Notes |
| --- | --- | --- |
| `btn` (+`btn-primary/ghost/outline/sm/xs/square`) | `Button` (variant contained/text/outlined, size small) / `IconButton` for square | `textTransform: 'none'` via theme |
| `join` + `join-item` | `ButtonGroup` / `ToggleButtonGroup` | pagination controls in DataTable footers |
| `badge` + tone classes | `Chip` (color, size small, variant) | `StatusBadge` re-map: success/warning/error/info/primary/default — one-line tone map swap, icons keep rendering inside |
| `alert alert-error/success/info` | `Alert` (severity, `icon={false}` to keep text-only look) | `.error/.ok` helper classes stay on the node for tests |
| `card`/`card-body`, `stat-card` | `Card` + `CardContent` (+ sx for stat typography) | Dashboard stat cards |
| `table-base` + `.table-compact` | `Table` `size="small"` + `TableContainer` (sticky header via `stickyHeader` + sx) | DataTable rewrite keeps `rowClassName`/`aria-label` passthrough and the footer slot |
| `modal`/`modal-box`/`modal-action` | `Dialog` (`fullWidth` + `maxWidth` for the sm/md/lg/xl sizes, `DialogActions` for footer) | **Deletes** Modal.tsx's hand-rolled Escape/focus-restore code — MUI provides both; keep aria-labelledby wiring |
| `tabs`/`tab`/`tab-content` (lift) | `Tabs` + `Tab` + panels | Kills the immediate-sibling CSS coupling hack in Tabs.tsx; role/aria-selected preserved |
| `drawer` (checkbox hack) | `Drawer` (temporary < lg, permanent ≥ lg) | claim-gated `<Sidebar>` content unchanged; focus trap comes free |
| `toggle` | `Switch` | Clients enabled toggle |
| `menu`/`dropdown` | `Menu` + `MenuItem` | Topbar account menu |
| `tooltip` (4) | `Tooltip` | icon-only controls |
| `collapse` on `<details>` | `Accordion` (+Summary/Details) | Catalog service/controller cards; keep the existing event-stopPropagation guards |
| `loading loading-spinner` | `CircularProgress` size 20 | DataTable busy state |
| native `<select>` ×3 | `Select` + `MenuItem` | triggers ledger #1/#2 test sync |
| `breadcrumbs` | `Breadcrumbs` + `Typography` | Topbar |
| `kbd` | keep as a tiny CSS utility class | display-only, not worth a component |
| `input`/`textarea`/`checkbox` in forms | `TextField` / `Checkbox` inside `FormField` | Form.tsx keeps its API; `.field`/`.field-*` classes ride along |

## 7. Phased conversion plan & commit sequence

Order = shared layers first (highest leverage), pages in docs/15's proven risk order (smallest first, Users last), daisyUI deleted only when nothing references it. Per-commit exit criterion: `npm run test` (admin-web) + `npm run lint` green; final gate `npm run test:all` at root. Phases 0–5 change no page markup except where named.

| # | Commit | Scope | Risk |
| --- | --- | --- | --- |
| 0 | `feat(console): install MUI + theme/cssVariables + CssBaseline + tailwind bridge + test-env stubs` | deps (@mui/material@^9, @emotion/react, @emotion/styled), theme.ts, palette capture script output, styles.css bridge §5, setup.ts matchMedia stub | Low — zero visual change, daisy still active; validates the bridge & stubs |
| 1 | `feat(console): StatusBadge→Chip, Toasts restyle, EmptyState/PageHeader on MUI` | tone map → Chip color; classes kept | Low |
| 2 | `feat(console): form system → TextField/Select/Checkbox + Login page` | FormField keeps label/help/error API + `.field-*` classes; Login.tsx converted (it's the form classes' edge consumer) | Low |
| 3 | `feat(console): Modal → Dialog` | delete custom a11y code; size map sm/md/lg/xl → maxWidth; UserDetailModal/BulkActionsModal bodies ride along | Medium |
| 4 | `feat(console): DataTable → MUI Table` | stickyHeader, size small, rowClassName passthrough (alert-row), footer slot; **Security converts in this commit** to prove `alert-row` + the select-filter (ledger #1) end-to-end | Medium |
| 5 | `feat(console): Tabs → MUI Tabs; Topbar menu/tooltip; dark mode via useColorScheme` | kills the sibling-selector hack; Topbar toggle keeps aria-labels + localStorage key | Medium |
| 6 | `feat(console): shell — Drawer sidebar (temporary/permanent), breadcrumbs` | claim gating byte-identical; focus trap free | Medium |
| 7 | `feat(console): convert Tokens + Sessions + Scopes` | Tokens visual test; Sessions destructive-action confirm; Scopes `.check-row` preservation | Medium |
| 8 | `feat(console): convert Clients` | secret-reveal pattern, Switch toggle, scope picker | Medium |
| 9 | `feat(console): convert Catalog + ClaimBuilderDialog + NamespacePicker + ClaimTreePicker` | Accordion conversion, native selects → Select (ledger #1/#2 land here), tree restyle | High — largest interactive surface |
| 10 | `feat(console): convert Users` | tabbed modals on Dialog+Tabs, bulk-actions modal, 585-line test file as the net | High — do last, every pattern proven |
| 11 | `chore(console): remove daisyui — @plugin, dependency, dead CSS; styles.css = bridge + tokens` | grep gate: `grep -rE 'btn-|badge-|alert-|modal-|tab-|drawer|collapse|join-|kbd|loading-' src` returns 0 | Low by then |
| 12 | `docs: record the MUI migration (docs/10 + README)` | repo convention | — |

## 8. Risks & mitigations

| Risk | Mitigation |
| --- | --- |
| MUI Select breaks the 4 `selectOptions` test sites | Ledger §4 names them; ~6-line rewrites each, called out in the commit (convention already allows "minimal label-sync edits") |
| Cascade conflicts (Tailwind reset vs Emotion) | v4 layers lose to unlayered Emotion — favorable by construction; fallback is dropping Tailwind preflight (§3.3) |
| `useMediaQuery` crashes in jsdom | matchMedia stub lands in phase 0, before any MUI component renders in tests |
| Visual drift while porting palette by memory | palette captured from computed daisy vars by script (§3.1), not hand-picked |
| Tailwind `@theme inline` var-bridge edge cases | verified in phase 0 with the app running light+dark before any component converts |
| Bundle growth (Emotion + MUI core vs daisy's ~30 KB) | acceptable for an internal console; Vite tree-shakes; no MUI X |
| Modal focus/Escape regressions | MUI replaces hand-rolled logic — Users.test tabbed-modal flows exercise it heavily |
| Operators' stored dark-mode preference | same localStorage key `idp-admin-theme` is reused |

## 9. Definition of done

1. `daisyui` absent from `apps/admin-web/package.json`; no `@plugin 'daisyui'`; grep for daisy component/color classes in `src/` returns zero.
2. Every surface in §6's table renders MUI components; DataTable/FormField/Modal/Tabs/StatusBadge keep their public APIs and the §4 class contracts.
3. Full suite green (`npm run test` in admin-web; `npm run test:all` at root) with only the §4 ledger edits — nothing else touched in test files.
4. Dark mode toggles via Topbar, persists under `idp-admin-theme`, follows `prefers-color-scheme` when unset; bridged Tailwind utilities switch with it.
5. `git diff` on `src/api/`, `src/auth/` (except none expected), routing and claim gating is empty; docs/15's non-goals (no API/feature changes) hold.
6. Responsive verified at 375/768/1280 px: Drawer on mobile, tables scroll in place, no horizontal page overflow.

---

*Implementation status will be tracked in `docs/10-implementation-status.md` as phases land, per repo convention.*
