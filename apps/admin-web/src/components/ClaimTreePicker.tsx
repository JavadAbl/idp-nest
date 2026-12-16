import { useEffect, useMemo, useState } from 'react';
import { Boxes, ChevronDown, ChevronRight, Layers, Loader2, Lock, Search } from 'lucide-react';
import { api, type CatalogService } from '../api/client.js';
import { Button, Checkbox, Chip, TextField } from '@mui/material';

/**
 * Hierarchical claim picker for every grant path (bundle create/edit, user
 * grant/revoke, bulk grant). Mirrors the Catalog page — service → controller
 * → action — so the admin picks from the same tree they curate there.
 *
 * Every node row carries its own checkbox and grants the key at that level:
 * - service checkbox  → `service` (namespace wildcard, covers future actions)
 * - controller row    → `service.controller` (controller wildcard)
 * - action row        → `service.controller.action` (full leaf key)
 *
 * THE TREE SHOWS WHAT A PICK COVERS:
 * - when a service/controller is picked, every child row renders as checked
 *   (inherited) — its own box is disabled while the ancestor is the live one
 * - unchecking an inherited child REFINES the ancestor instead of clearing
 *   it: the wildcard is replaced by the ancestor's other children, so
 *   siblings keep their grant (the clicked node alone is excluded)
 *
 * `covered` is what the subject already holds (a user's current grants, a
 * bundle's claims on edit). Those render as a LOCKED checked state, so the
 * tree opens showing current grant status; they are display-only here —
 * unassigning happens on the page that owns them (Users drawer shows the
 * provenance, the Bundles drawer edits its own list).
 */
export function ClaimTreePicker({
  selected,
  onChange,
  label,
  help,
  covered = [],
  coveredNote = 'held',
  maxOpen = 2,
  namespaceFilter,
}: {
  selected: string[];
  onChange: (next: string[]) => void;
  label: string;
  help?: string;
  /** keys the subject already holds — shown locked-on at their level */
  covered?: string[];
  /** what to call the locked state in the tooltip/legend (e.g. 'from bundle') */
  coveredNote?: string;
  /** auto-expand this many top services on first load */
  maxOpen?: number;
  /** restrict the tree to ONE service namespace (roles are single-namespace:
   *  the create/edit modals pick the namespace first, then only its claims
   *  are offered — the picker itself becomes namespace-blind-proof) */
  namespaceFilter?: string;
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
  const held = useMemo(() => new Set(covered), [covered]);

  /** [service, service.controller] ancestors of a key, nearest last. */
  function ancestorsOfKey(key: string): string[] {
    const parts = key.split('.');
    const out: string[] = [parts[0]];
    if (parts.length > 1) out.push(`${parts[0]}.${parts[1]}`);
    return out;
  }

  /**
   * Toggle with refine. Checking a node adds its key. Unchecking:
   * (a) the node's own key is selected → remove it;
   * (b) the node is only ON because an ancestor wildcard covers it →
   *     replace that ancestor with its other catalog children (the clicked
   *     node is excluded), so the siblings survive as their own keys.
   * `covered` entries are never editable (locked rows never reach here).
   */
  function toggle(key: string) {
    if (chosen.has(key)) {
      onChange(selected.filter((k) => k !== key));
      return;
    }
    const inherited = ancestorsOfKey(key).find((a) => chosen.has(a));
    if (!inherited) {
      onChange([...selected, key].sort());
      return;
    }
    // split the wildcard: keep everything under it except the clicked node
    const kept = otherChildrenOf(inherited, key);
    onChange([...selected.filter((k) => k !== inherited), ...kept].sort());
  }

  /**
   * The catalog children of `ancestor` other than `exclude`: every
   * controller of a service (service-level split), or every action of a
   * controller (controller-level split). Only nodes the catalog actually
   * offers — nothing is invented.
   */
  function otherChildrenOf(ancestor: string, exclude: string): string[] {
    if (!tree) return [];
    const parts = ancestor.split('.');
    const out: string[] = [];
    for (const svc of tree) {
      if (svc.service !== parts[0]) continue;
      if (parts.length === 1) {
        for (const c of svc.controllers) {
          const ck = `${svc.service}.${c.controller}`;
          if (ck !== exclude) out.push(ck);
        }
      } else if (svc.service === parts[0] && parts.length === 2) {
        const ctrl = svc.controllers.find((c) => `${svc.service}.${c.controller}` === ancestor);
        if (!ctrl) continue;
        for (const a of ctrl.actions) {
          const ak = `${ancestor}.${a.action}`;
          if (ak !== exclude) out.push(ak);
        }
      }
    }
    return out;
  }

  const filtering = Boolean(filter.trim());

  /**
   * Filtered view of the tree, same semantics as the Catalog page: a node is
   * kept if it or any descendant matches, so a hit is never hidden inside a
   * collapsed parent.
   */
  const shown = useMemo(() => {
    // single-namespace mode: drop every other service BEFORE the text
    // filter runs, so a stray search term cannot surface foreign namespaces.
    const scoped = namespaceFilter ? (tree ?? []).filter((svc) => svc.service === namespaceFilter) : (tree ?? []);
    const term = filter.trim().toLowerCase();
    if (!term) return scoped;
    return scoped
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
  }, [tree, filter, namespaceFilter]);

  return (
    <div className="form-control w-full" data-testid="claim-tree-picker">
      <div className="label pb-1">
        <span className="label-text">{label}</span>
        <span className="label-text-alt hint">{selected.length} selected</span>
      </div>

      {/* selected + held keys as badges — always visible, so the drawer
          works even with the tree collapsed. Held ones are lock-badged. */}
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
        {covered.map((k) => (
          <Chip
            key={`held-${k}`}
            size="small"
            className="font-mono"
            title={`${coveredNote} — managed outside this picker`}
            icon={<Lock className="size-3" aria-hidden />}
            label={k}
          />
        ))}
        {selected.length === 0 && covered.length === 0 && (
          <span className="hint">none — open the catalog below and pick claims</span>
        )}
      </div>

      {help && <p className="hint mt-1">{help}</p>}

      <div className="mt-2 flex items-center gap-1">
        <TextField
          type="search"
          size="small"
          className="w-full"
          placeholder="filter services, controllers, actions…"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          slotProps={{ input: { 'aria-label': `filter ${label} catalog`, startAdornment: <Search className="mx-2 size-4 opacity-50" aria-hidden /> } }}
        />
        {filter && (
          <Button type="button" variant="text" size="small" onClick={() => setFilter('')}>
            clear
          </Button>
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
              held={held}
              coveredNote={coveredNote}
              onToggle={toggle}
              filtering={filtering}
              forceOpen={filtering || i < maxOpen}
            />
          ))}
        </div>
      )}

      <p className="hint mt-1">
        service / controller boxes are wildcard grants — they cover future actions; a parent pick checks all its
        children (unchecking one splits the parent into the rest)
        {covered.length > 0 && ` · ${coveredNote} rows are locked on`}
      </p>
    </div>
  );
}

/** One service card: its own checkbox + nested controller disclosures. */
function ServiceNode({
  svc,
  chosen,
  held,
  coveredNote,
  onToggle,
  filtering,
  forceOpen,
}: {
  svc: CatalogService;
  chosen: Set<string>;
  held: Set<string>;
  coveredNote: string;
  onToggle: (key: string) => void;
  filtering: boolean;
  forceOpen: boolean;
}) {
  // open when filtering, among the first cards, or when anything inside is
  // on — a held/selected node must be visible without digging for it.
  const anythingOn =
    chosen.has(svc.service) ||
    held.has(svc.service) ||
    svc.controllers.some(
      (c) =>
        chosen.has(`${svc.service}.${c.controller}`) ||
        held.has(`${svc.service}.${c.controller}`) ||
        c.actions.some(
          (a) =>
            chosen.has(`${svc.service}.${c.controller}.${a.action}`) ||
            held.has(`${svc.service}.${c.controller}.${a.action}`),
        ),
    );
  const [open, setOpen] = useState((forceOpen && !filtering) || anythingOn);
  useEffect(() => {
    if (filtering) setOpen(true);
  }, [filtering]);
  // seeds/covered keys often arrive after mount (drawer loads the effective
  // view async) — re-open when something inside turns on so held rows show.
  useEffect(() => {
    if (anythingOn) setOpen(true);
  }, [anythingOn]);

  const svcLocked = held.has(svc.service);
  const svcOn = chosen.has(svc.service) || svcLocked;

  return (
    <div className="border-b border-base-300 last:border-b-0">
      <div className="flex items-center gap-2 bg-base-200/50 px-2 py-1.5">
        <Checkbox
          size="small"
          checked={svcOn}
          readOnly={svcLocked}
          disabled={svcLocked}
          onChange={() => onToggle(svc.service)}
          slotProps={{ input: { 'aria-label': `grant the whole ${svc.service} namespace (wildcard)${svcLocked ? ` — ${coveredNote}` : ''}` } }}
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
            {svc.controllers.reduce((n, c) => n + c.actions.length, 0)} action
            {svc.controllers.reduce((n, c) => n + c.actions.length, 0) === 1 ? '' : 's'}
          </span>
        </button>
        {svcLocked ? (
          <Chip
            size="small"
            title={`${coveredNote} — read-only here`}
            icon={<Lock className="size-2.5" aria-hidden />}
            label={coveredNote}
          />
        ) : (
          svcOn && <Chip size="small" color="primary" label="wildcard" />
        )}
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
              held={held}
              coveredNote={coveredNote}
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
  held,
  coveredNote,
  onToggle,
  filtering,
}: {
  service: string;
  controller: string;
  actions: Array<{ action: string; source: string; title: string | null }>;
  chosen: Set<string>;
  held: Set<string>;
  coveredNote: string;
  onToggle: (key: string) => void;
  filtering: boolean;
}) {
  const key = `${service}.${controller}`;
  const svcChosen = chosen.has(service);
  const svcHeld = held.has(service);
  // inherited-on: the service wildcard covers this controller
  const ctrlChosen = chosen.has(key);
  const ctrlHeld = held.has(key);
  const ctrlOn = ctrlChosen || ctrlHeld || svcChosen || svcHeld;
  // locked only when the COVERED thing is what's on (a chosen service
  // wildcard still lets you split it by unchecking here)
  const ctrlLocked = ctrlHeld || (svcHeld && !svcChosen);
  const ctrlWildcardShown = ctrlChosen || (svcChosen && !ctrlHeld);

  const leavesOn = actions.filter(
    (a) => chosen.has(`${key}.${a.action}`) || held.has(`${key}.${a.action}`) || ctrlOn,
  ).length;

  const [open, setOpen] = useState(ctrlOn || leavesOn > 0);
  useEffect(() => {
    if (filtering) setOpen(true);
  }, [filtering]);
  // late-arriving seeds: open the controller when it or a leaf turns on
  useEffect(() => {
    if (ctrlOn || leavesOn > 0) setOpen(true);
  }, [ctrlOn, leavesOn]);

  return (
    <div className="mt-1 rounded-lg border border-base-300">
      <div className="flex items-center gap-2 px-2 py-1.5">
        <Checkbox
          size="small"
          checked={ctrlOn}
          readOnly={ctrlLocked}
          disabled={ctrlLocked}
          onChange={() => onToggle(key)}
          slotProps={{ input: { 'aria-label': `grant all of ${key} (controller wildcard)${ctrlLocked ? ` — ${coveredNote}` : ''}` } }}
        />
        <button
          type="button"
          className="flex min-w-0 grow items-center gap-2 text-left"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          aria-label={`expand ${key}`}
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
            {leavesOn > 0 && ` · ${leavesOn}/${actions.length} on`}
          </span>
        </button>
        {ctrlLocked ? (
          <Chip
            size="small"
            title={`${coveredNote} — read-only here`}
            icon={<Lock className="size-2.5" aria-hidden />}
            label={coveredNote}
          />
        ) : (
          ctrlWildcardShown && <Chip size="small" color="primary" label="wildcard" />
        )}
      </div>

      {open && (
        <ul className="border-t border-base-300">
          {actions.map((a) => {
            const leaf = `${key}.${a.action}`;
            const leafChosen = chosen.has(leaf);
            const leafHeld = held.has(leaf);
            // inherited: an ancestor wildcard covers this leaf
            const inherited = ctrlOn || svcChosen || svcHeld;
            const on = leafChosen || leafHeld || inherited;
            const locked = leafHeld || (inherited && (held.has(service) || held.has(key)) && !chosen.has(service) && !chosen.has(key));
            return (
              <li
                key={a.action}
                className="flex items-center gap-2 px-3 py-1 hover:bg-base-200/60"
              >
                <Checkbox
                  size="small"
                  checked={on}
                  readOnly={locked}
                  disabled={locked}
                  onChange={() => onToggle(leaf)}
                  slotProps={{ input: { 'aria-label': `grant ${leaf}${locked ? ` — ${coveredNote}` : ''}` } }}
                />
                <code className="font-mono text-sm">{a.action}</code>
                <span className="hint truncate">{a.title || '—'}</span>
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
