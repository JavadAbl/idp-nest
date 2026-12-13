import { useEffect, useMemo, useState } from 'react';
import { Boxes, ChevronDown, ChevronRight, Layers, Loader2, Search } from 'lucide-react';
import { api, type CatalogService } from '../api/client.js';

/**
 * Hierarchical claim picker for every grant path (bundle create/edit, user
 * grant/revoke, bulk grant). Mirrors the Catalog page — service → controller
 * → action — so the admin picks from the same tree they curate there,
 * instead of typing full keys into a free-text box (docs/08: typos must not
 * become grants; the IdP re-checks server-side, this just makes the valid
 * keys impossible to miss).
 *
 * Every node row carries its OWN checkbox and grants the key at that level:
 * - service checkbox  → `service` (namespace wildcard, covers future actions)
 * - controller row    → `service.controller` (controller wildcard)
 * - action row        → `service.controller.action` (full leaf key)
 * The catalog is approved-leaves-only, so any box the tree offers is by
 * definition grantable — the free-text grammar checks (isValidClaimKey)
 * stay server-side and in the few remaining typed paths.
 */
export function ClaimTreePicker({
  selected,
  onChange,
  label,
  help,
  maxOpen = 2,
}: {
  selected: string[];
  onChange: (next: string[]) => void;
  label: string;
  help?: string;
  /** auto-expand this many top services on first load */
  maxOpen?: number;
}) {
  const [tree, setTree] = useState<CatalogService[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filter, setFilter] = useState('');

  useEffect(() => {
    let cancelled = false;
    api
      .catalog()
      .then((t) => !cancelled && setTree(t))
      .catch((e) => !cancelled && setLoadError((e as Error).message));
    return () => {
      cancelled = true;
    };
  }, []);

  const chosen = useMemo(() => new Set(selected), [selected]);

  function toggle(key: string) {
    if (chosen.has(key)) onChange(selected.filter((k) => k !== key));
    else onChange([...selected, key].sort());
  }

  const filtering = Boolean(filter.trim());

  /**
   * Filtered view of the tree, same semantics as the Catalog page: a node is
   * kept if it or any descendant matches, so a hit is never hidden inside a
   * collapsed parent.
   */
  const shown = useMemo(() => {
    const term = filter.trim().toLowerCase();
    if (!term || !tree) return tree ?? [];
    return tree
      .map((svc) => ({
        ...svc,
        controllers: svc.controllers
          .map((c) => ({
            ...c,
            actions: c.actions.filter(
              (a) =>
                svc.service.includes(term) ||
                c.controller.includes(term) ||
                a.action.includes(term) ||
                (a.title ?? '').toLowerCase().includes(term),
            ),
          }))
          .filter((c) => c.actions.length > 0 || c.controller.includes(term) || svc.service.includes(term)),
      }))
      .filter((svc) => svc.controllers.length > 0 || svc.service.includes(term));
  }, [tree, filter]);

  return (
    <div className="form-control w-full" data-testid="claim-tree-picker">
      <div className="label pb-1">
        <span className="label-text">{label}</span>
        <span className="label-text-alt hint">{selected.length} selected</span>
      </div>

      {/* selected keys as removable badges — always visible, so the drawer
          works even with the tree collapsed. Same pattern as NamespacePicker. */}
      <div
        role="group"
        aria-label={`${label} selected keys`}
        className="flex min-h-8 w-full flex-wrap items-center gap-1 rounded-lg border border-base-300 bg-base-100 px-2 py-1"
      >
        {selected.map((k) => (
          <span key={k} className="badge badge-primary badge-sm gap-1 font-mono">
            {k}
            <button
              type="button"
              aria-label={`remove ${k}`}
              className="cursor-pointer"
              onClick={() => toggle(k)}
            >
              ×
            </button>
          </span>
        ))}
        {selected.length === 0 && (
          <span className="hint">none — open the catalog below and pick claims</span>
        )}
      </div>

      {help && <p className="hint mt-1">{help}</p>}

      <div className="mt-2 flex gap-1">
        <label className="input input-bordered input-sm flex w-full items-center gap-2">
          <Search className="size-4 opacity-50" aria-hidden />
          <input
            type="search"
            className="grow bg-transparent outline-none"
            placeholder="filter services, controllers, actions…"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            aria-label={`filter ${label} catalog`}
          />
        </label>
        {filter && (
          <button type="button" className="btn btn-ghost btn-xs" onClick={() => setFilter('')}>
            clear
          </button>
        )}
      </div>

      {loadError ? (
        <p className="error mt-2" role="alert">
          {loadError}
        </p>
      ) : tree === null ? (
        <div className="mt-2 flex items-center gap-2 rounded-box border border-base-300 bg-base-100 p-4">
          <Loader2 className="size-4 animate-spin text-primary" aria-hidden />
          <span className="hint">loading the catalog…</span>
        </div>
      ) : tree.length === 0 ? (
        <p className="hint mt-2">the catalog is empty — register claims on the Catalog page first</p>
      ) : shown.length === 0 ? (
        <p className="hint mt-2">no catalog entries match “{filter.trim()}”</p>
      ) : (
        <div className="mt-2 max-h-72 overflow-y-auto rounded-box border border-base-300 bg-base-100">
          {shown.map((svc, i) => (
            <ServiceNode
              key={svc.service}
              svc={svc}
              chosen={chosen}
              onToggle={toggle}
              filtering={filtering}
              forceOpen={filtering || i < maxOpen}
            />
          ))}
        </div>
      )}

      <p className="hint mt-1">
        service / controller boxes are wildcard grants — they cover future actions; action boxes are exact keys
      </p>
    </div>
  );
}

/** One service card: its own checkbox + nested controller disclosures. */
function ServiceNode({
  svc,
  chosen,
  onToggle,
  filtering,
  forceOpen,
}: {
  svc: CatalogService;
  chosen: Set<string>;
  onToggle: (key: string) => void;
  filtering: boolean;
  forceOpen: boolean;
}) {
  const [open, setOpen] = useState(forceOpen && !filtering);
  // While filtering, cards are forced open — a collapsed parent must not
  // hide a match; keep the manual state for when the filter clears.
  useEffect(() => {
    if (filtering) setOpen(true);
  }, [filtering]);

  const actionCount = svc.controllers.reduce((n, c) => n + c.actions.length, 0);
  const svcChecked = chosen.has(svc.service);

  return (
    <div className="border-b border-base-300 last:border-b-0">
      <div className="flex items-center gap-2 bg-base-200/50 px-2 py-1.5">
        <input
          type="checkbox"
          className="checkbox checkbox-xs checkbox-primary"
          checked={svcChecked}
          onChange={() => onToggle(svc.service)}
          aria-label={`grant the whole ${svc.service} namespace (wildcard)`}
        />
        <button
          type="button"
          className="flex min-w-0 grow items-center gap-2 text-left"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          aria-label={`expand ${svc.service}`}
        >
          {open ? (
            <ChevronDown className="size-3.5 shrink-0 text-base-content/50" aria-hidden />
          ) : (
            <ChevronRight className="size-3.5 shrink-0 text-base-content/50" aria-hidden />
          )}
          <Boxes className="size-3.5 shrink-0 text-primary" aria-hidden />
          <span className="truncate font-mono text-sm font-semibold">{svc.service}</span>
          <span className="hint">
            {svc.controllers.length} controller{svc.controllers.length === 1 ? '' : 's'} ·{' '}
            {actionCount} action{actionCount === 1 ? '' : 's'}
          </span>
        </button>
        {/* the selected-count pill makes what the checkbox will do explicit:
            service-level = wildcard over this whole card */}
        {svcChecked && <span className="badge badge-primary badge-xs">wildcard</span>}
      </div>

      {open && (
        <div className="px-2 pb-2">
          {svc.controllers.map((c) => (
            <ControllerNode
              key={c.controller}
              service={svc.service}
              controller={c.controller}
              actions={c.actions}
              chosen={chosen}
              onToggle={onToggle}
              filtering={filtering}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/** One controller disclosure inside a service. */
function ControllerNode({
  service,
  controller,
  actions,
  chosen,
  onToggle,
  filtering,
}: {
  service: string;
  controller: string;
  actions: Array<{ action: string; source: string; title: string | null }>;
  chosen: Set<string>;
  onToggle: (key: string) => void;
  filtering: boolean;
}) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (filtering) setOpen(true);
  }, [filtering]);

  const key = `${service}.${controller}`;
  const ctrlChecked = chosen.has(key);
  const leafKeys = actions.map((a) => `${key}.${a.action}`);
  const leavesChecked = leafKeys.filter((k) => chosen.has(k)).length;

  return (
    <div className="mt-1 rounded-lg border border-base-300">
      <div className="flex items-center gap-2 px-2 py-1.5">
        <input
          type="checkbox"
          className="checkbox checkbox-xs"
          checked={ctrlChecked}
          onChange={() => onToggle(key)}
          aria-label={`grant all of ${key} (controller wildcard)`}
        />
        <button
          type="button"
          className="flex min-w-0 grow items-center gap-2 text-left"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          aria-label={`expand ${service}.${controller}`}
        >
          {open ? (
            <ChevronDown className="size-3 shrink-0 text-base-content/40" aria-hidden />
          ) : (
            <ChevronRight className="size-3 shrink-0 text-base-content/40" aria-hidden />
          )}
          <Layers className="size-3.5 shrink-0 text-secondary" aria-hidden />
          <span className="truncate font-medium">{controller}</span>
          <span className="hint">
            {actions.length} action{actions.length === 1 ? '' : 's'}
            {leavesChecked > 0 && ` · ${leavesChecked} picked`}
          </span>
        </button>
      </div>

      {open && (
        <ul className="border-t border-base-300">
          {actions.map((a) => {
            const leaf = `${key}.${a.action}`;
            const on = chosen.has(leaf);
            return (
              <li
                key={a.action}
                className="flex items-center gap-2 px-3 py-1 hover:bg-base-200/60"
              >
                <input
                  type="checkbox"
                  className="checkbox checkbox-xs"
                  checked={on}
                  onChange={() => onToggle(leaf)}
                  aria-label={`grant ${leaf}`}
                />
                <code className="font-mono text-sm">{a.action}</code>
                <span className="hint truncate">{a.title || '—'}</span>
                {/* the full key next to each leaf: picking several actions
                    across controllers should read unambiguously in the badges */}
                <code className="kbd kbd-sm ml-auto hidden sm:inline">{leaf}</code>
              </li>
            );
          })}
          {actions.length === 0 && (
            <li className="hint px-3 py-1.5">no actions on this controller yet</li>
          )}
        </ul>
      )}
    </div>
  );
}

/** Chip row showing keys already held (grants drawer) — keys from the picker
 *  only; this stays a display affordance so every grant still flows through
 *  ClaimTreePicker.onChange. */
export function SelectedKeysBadges({
  keys,
  onRemove,
  emptyText,
}: {
  keys: string[];
  onRemove: (k: string) => void;
  emptyText: string;
}) {
  if (keys.length === 0) return <span className="hint">{emptyText}</span>;
  return (
    <span className="flex flex-wrap gap-1">
      {keys.map((k) => (
        <span key={k} className="badge badge-primary badge-sm gap-1 font-mono">
          {k}
          <button type="button" aria-label={`remove ${k}`} className="cursor-pointer" onClick={() => onRemove(k)}>
            ×
          </button>
        </span>
      ))}
    </span>
  );
}
