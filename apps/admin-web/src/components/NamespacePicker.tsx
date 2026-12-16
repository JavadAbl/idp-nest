import { useMemo, useRef, useState, useId } from 'react';
import type { NamespaceView } from '../api/client.js';
import { Button, Checkbox, Chip, TextField } from '@mui/material';

/**
 * Multi-select picker for service namespaces (scope create/edit).
 *
 * Lists every namespace the IdP knows — clients' serviceNamespace ∪ the
 * claim catalog's services — with an origin hint (which client registered
 * it, whether the catalog has entries for it). Namespaces can also be
 * typed in free-form: a scope may legitimately reference a service whose
 * client isn't registered yet (fail-closed still applies — an unknown
 * namespace releases nothing until claims exist for it).
 */
export function NamespacePicker({
  namespaces,
  selected,
  onChange,
  label,
  invalid,
}: {
  namespaces: NamespaceView[];
  selected: string[];
  onChange: (next: string[]) => void;
  label: string;
  invalid?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const listboxId = useId();

  const known = useMemo(() => new Set(namespaces.map((n) => n.service)), [namespaces]);
  // custom entries: typed namespaces not (yet) known to the IdP
  const custom = useMemo(() => selected.filter((s) => !known.has(s)), [selected, known]);

  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase();
    return namespaces.filter((n) => !f || n.service.includes(f));
  }, [namespaces, filter]);

  function toggle(service: string) {
    onChange(selected.includes(service) ? selected.filter((s) => s !== service) : [...selected, service].sort());
  }

  function addCustom() {
    const value = filter.trim().toLowerCase();
    // bare namespaces only — same shape the API enforces server-side
    if (!value || !/^[a-z0-9-]{2,50}$/.test(value) || selected.includes(value)) return;
    onChange([...selected, value].sort());
    setFilter('');
  }

  return (
    <div ref={rootRef} className="form-control w-full" data-testid="namespace-picker">
      <div className="label pb-1">
        <span className="label-text">{label}</span>
        <span className="label-text-alt hint">{selected.length} selected</span>
      </div>

      {/* selected namespaces as removable badges (also the dropdown trigger) */}
      <div
        role="group"
        aria-label={label}
        className={`flex min-h-8 w-full cursor-text flex-wrap items-center gap-1 rounded-lg border px-2 py-1 ${
          invalid ? 'border-error' : 'border-base-300'
        } bg-base-100`}
        onClick={() => setOpen(true)}
      >
        {selected.map((s) => (
          <Chip
            key={s}
            size="small"
            color="primary"
            label={s}
            onClick={(e) => {
              e.stopPropagation();
              toggle(s);
            }}
            // aria-label on the whole chip keeps the 'remove <ns>' button
            // contract the tests click
            aria-label={`remove ${s}`}
            onDelete={(e) => {
              e.stopPropagation();
              toggle(s);
            }}
          />
        ))}
        {selected.length === 0 && <span className="hint">none — pick namespaces below</span>}
      </div>

      <Button
        type="button"
        variant="text"
        size="small"
        className="mt-1 justify-start px-2"
        aria-expanded={open}
        aria-controls={listboxId}
        onClick={() => setOpen((o) => !o)}
      >
        {open ? '▾ hide namespace list' : '▸ pick from known namespaces'}
      </Button>

      {open && (
        <div id={listboxId} className="mt-1 rounded-lg border border-base-300 bg-base-100 p-2">
          <div className="flex gap-1">
            <TextField
              size="small"
              className="w-full"
              placeholder="filter… or type a new namespace + Add"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addCustom();
                }
              }}
              slotProps={{ input: { 'aria-label': 'filter or add namespace' } }}
            />
            <Button variant="contained" color="secondary" size="small" onClick={addCustom} disabled={!filter.trim()}>
              Add
            </Button>
          </div>

          {custom.length > 0 && (
            <p className="hint mt-1">
              custom: {custom.join(', ')} — no client/catalog knows these yet; they release nothing until claims exist
            </p>
          )}

          <ul className="mt-2 max-h-48 overflow-y-auto">
            {shown.map((n) => (
              <li key={n.service}>
                <label className="flex cursor-pointer items-center gap-2 rounded px-1 py-0.5 hover:bg-base-200">
                  <Checkbox
                    size="small"
                    checked={selected.includes(n.service)}
                    onChange={() => toggle(n.service)}
                    slotProps={{ input: { 'aria-label': `assign namespace ${n.service}` } }}
                  />
                  <code className="kbd kbd-sm">{n.service}</code>
                  <span className="hint text-xs">
                    {n.clients.length > 0 ? n.clients.join(', ') : 'no client'}
                    {' · '}
                    {n.inCatalog ? 'in catalog' : 'not in catalog'}
                  </span>
                </label>
              </li>
            ))}
            {shown.length === 0 && (
              <li className="hint p-1">
                no known namespace matches “{filter.trim()}” — press Add to use it anyway
              </li>
            )}
          </ul>
        </div>
      )}
    </div>
  );
}
