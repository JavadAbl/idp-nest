import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Boxes,
  CircleAlert,
  Inbox,
  KeyRound,
  Layers,
  Loader2,
  Plus,
  RefreshCw,
  Sprout,
  Trash2,
  UserCog,
  type LucideIcon,
} from 'lucide-react';
import { api, type CatalogService } from '../../api/client.js';
import { Alert, Button, IconButton, TextField } from '@mui/material';
import { useToast } from '../../components/Toasts.js';
import { Modal } from '../../components/Modal.js';
import { PageHeader } from '../../components/PageHeader.js';
import { ClaimBuilderDialog } from './ClaimBuilderDialog.js';

/**
 * Where a catalog leaf came from. Rendered as an icon with a tooltip rather
 * than a per-row pill: the label repeats on every row, so the legend under
 * the toolbar carries the colour and the name once.
 */
const SOURCE_META: Record<string, { label: string; icon: LucideIcon; tone: string }> = {
  broker: { label: 'declared by the client’s catalog sync', icon: RefreshCw, tone: 'text-info' },
  admin: { label: 'registered by an admin in this console', icon: UserCog, tone: 'text-success' },
  seed: { label: 'registered by the seeder', icon: Sprout, tone: 'text-base-content/40' },
};

/** '1 controller' / '3 controllers' — the tree counts read as prose. */
function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

interface RetireTarget {
  key: string;
  service: string;
  controller: string;
  action: string;
  source: string;
  title: string | null;
}

/**
 * The claim catalog (docs/04): the authoritative list of grantable claims,
 * grouped service → controller → action so every action's owner is visible.
 *
 * Both levels collapse and BOTH START CLOSED: the catalog grows with every
 * deployed service, so the first screen is a short list of services rather
 * than hundreds of rows. Opening a service reveals its controllers; opening
 * a controller reveals its actions.
 *
 * Two ways an entry gets here, distinguished by its source icon:
 * - **broker**: the client pushed its catalog on the broker at startup. It
 *   sends BARE `controller/action` claims and the IdP prefixes them with the
 *   service name from the verified client row. When a client stops declaring
 *   a claim, reconciliation retires it.
 * - **admin** / **seed**: registered by hand here, or by the seeder.
 *
 * There is no approval step. Being in this catalog only makes a claim
 * GRANTABLE — you grant it to a user in the Users drawer.
 */
export function CatalogPage() {
  const [tree, setTree] = useState<CatalogService[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState('');
  // Expanded nodes, keyed by service and by `service.controller`. Both
  // levels are closed until the admin opens them.
  const [openServices, setOpenServices] = useState<Set<string>>(new Set());
  const [openControllers, setOpenControllers] = useState<Set<string>>(new Set());
  // Distinguishes "not fetched yet" from "fetched, nothing there" so the
  // empty state does not flash on every load.
  const [loading, setLoading] = useState(true);
  const { toast } = useToast();

  // dialog state — null when closed
  const [builder, setBuilder] = useState<{ service?: string; controller?: string } | null>(null);
  const [retiring, setRetiring] = useState<RetireTarget | null>(null);

  const load = useCallback(async () => {
    try {
      setTree(await api.catalog());
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const filtering = Boolean(filter.trim());

  /** Free-text filter across service, controller, action and title. */
  const shown = useMemo(() => {
    const term = filter.trim().toLowerCase();
    if (!term) return tree;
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
          // keep a controller whose own name matches, even if its actions do not
          .filter((c) => c.actions.length > 0 || c.controller.includes(term)),
      }))
      .filter((svc) => svc.controllers.length > 0 || svc.service.includes(term));
  }, [tree, filter]);

  const totals = useMemo(() => {
    let controllers = 0;
    let actions = 0;
    for (const svc of tree) {
      controllers += svc.controllers.length;
      for (const c of svc.controllers) actions += c.actions.length;
    }
    return { services: tree.length, controllers, actions };
  }, [tree]);

  async function register(entries: Array<{ key: string; title?: string }>) {
    await api.registerCatalogEntries(entries);
    toast(`registered ${entries.length === 1 ? entries[0].key : `${entries.length} claims`}`, 'ok');
    setBuilder(null);
    await load();
  }

  async function confirmRetire() {
    if (!retiring) return;
    setBusy(true);
    try {
      await api.retireCatalogEntry(retiring.key);
      toast(`retired ${retiring.key} — it is no longer grantable (existing grants kept for audit)`, 'ok');
      setRetiring(null);
      await load();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  /** Add-claims dialog opened from a service/controller header preselects it. */
  function openBuilder(initial?: { service?: string; controller?: string }) {
    setBuilder(initial ?? {});
  }

  /**
   * Track a disclosure's open state. While a filter is active the cards are
   * forced open, so the resulting toggle events are not the admin opening
   * anything — ignoring them preserves the manual state for after the filter.
   */
  function trackToggle(
    e: React.SyntheticEvent<HTMLDetailsElement>,
    set: React.Dispatch<React.SetStateAction<Set<string>>>,
    key: string,
  ) {
    if (filtering) return;
    const isOpen = e.currentTarget.open;
    set((prev) => {
      if (isOpen === prev.has(key)) return prev; // no-op
      const next = new Set(prev);
      if (isOpen) next.add(key);
      else next.delete(key);
      return next;
    });
  }

  return (
    <section className="flex flex-col gap-3">
      <PageHeader
        title="Claim catalog"
        filters={
          <>
            <TextField
              type="search"
              size="small"
              sx={{ maxWidth: 448, width: '100%' }}
              placeholder="filter services, controllers, actions…"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              // aria-label on the input element itself, so getByLabelText
              // resolves to the form control the tests type into
              slotProps={{ input: { 'aria-label': 'filter catalog' } }}
            />
            {/* Legend for the source icons on each action row. */}
            <div className="flex items-center gap-3 text-xs text-base-content/60">
              {Object.entries(SOURCE_META).map(([source, meta]) => {
                const Icon = meta.icon;
                return (
                  <span key={source} className="flex items-center gap-1">
                    <Icon className={`size-3.5 ${meta.tone}`} aria-hidden />
                    {source === 'broker' ? 'service' : source}
                  </span>
                );
              })}
            </div>
          </>
        }
        actions={
          <Button variant="contained" size="small" onClick={() => openBuilder()}>
            <Plus className="size-4" aria-hidden />
            Add claims
          </Button>
        }
      />

      {error && (
        <Alert severity="error" role="alert" icon={<CircleAlert className="size-4" aria-hidden />}>
          <span>{error}</span>
          <Button variant="text" size="small" onClick={() => setError(null)}>
            dismiss
          </Button>
        </Alert>
      )}

      {/* Result caption: the totals describe the tree, so they sit on it
          (the Users footer convention) — not in the header row. */}
      <p className="meta">
        {plural(totals.services, 'service')} · {plural(totals.controllers, 'controller')} · {plural(totals.actions, 'action')}
      </p>

      {loading ? (
        <div className="flex items-center justify-center gap-2 rounded-box border border-base-300 bg-base-100 p-8">
          <Loader2 className="size-4 animate-spin text-primary" aria-hidden />
          <span className="meta">loading the catalog…</span>
        </div>
      ) : tree.length === 0 ? (
        <div className="rounded-box border border-dashed border-base-300 bg-base-100 p-8 text-center">
          <Inbox className="mx-auto size-8 text-base-content/30" aria-hidden />
          <p className="mt-2 font-medium">The catalog is empty</p>
          <p className="meta mt-1">
            services declare claims by pushing their catalog on the broker at startup — or add them by hand here.
          </p>
          <Button variant="contained" size="small" sx={{ mt: 2 }} onClick={() => openBuilder()}>
            <Plus className="size-4" aria-hidden />
            Add claims
          </Button>
        </div>
      ) : shown.length === 0 ? (
        <p className="meta">no catalog entries match “{filter}”</p>
      ) : (
        <div className="flex flex-col gap-3">
          {shown.map((svc) => {
            const actionCount = svc.controllers.reduce((n, c) => n + c.actions.length, 0);
            return (
              // daisyUI .collapse over <details>: the native summary toggle
              // gives keyboard support and an accessible disclosure, and the
              // grid-template-rows transition animates without measuring.
              <details
                key={svc.service}
                className="collapse collapse-arrow rounded-box border border-base-300 bg-base-100"
                // A filter must show its matches — forcing nodes open keeps a
                // collapsed card from hiding the result being looked for.
                open={filtering || openServices.has(svc.service)}
                onToggle={(e) => trackToggle(e, setOpenServices, svc.service)}
              >
                <summary className="collapse-title flex flex-wrap items-center justify-between gap-2 bg-base-200/60">
                  <div className="flex min-w-0 items-center gap-2">
                    <Boxes className="size-4 shrink-0 text-primary" aria-hidden />
                    <h3 className="truncate font-mono text-base font-semibold">{svc.service}</h3>
                    <span className="hint truncate">
                      {plural(svc.controllers.length, 'controller')} · {plural(actionCount, 'action')}
                    </span>
                  </div>
                  {/* preventDefault keeps the click from also toggling the
                      <details>, otherwise "add action" would collapse the card */}
                  <Button
                    variant="text"
                    size="small"
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      openBuilder({ service: svc.service });
                    }}
                    aria-label={`add an action to ${svc.service}`}
                  >
                    <Plus className="size-3.5" aria-hidden />
                    action
                  </Button>
                </summary>

                <div className="collapse-content">
                  {svc.controllers.map((c) => {
                    const controllerKey = `${svc.service}.${c.controller}`;
                    return (
                      <details
                        key={c.controller}
                        className="collapse collapse-arrow border-t border-base-300"
                        open={filtering || openControllers.has(controllerKey)}
                        onToggle={(e) => trackToggle(e, setOpenControllers, controllerKey)}
                      >
                        <summary className="collapse-title flex flex-wrap items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2">
                            <Layers className="size-3.5 shrink-0 text-secondary" aria-hidden />
                            <span className="truncate font-medium">{c.controller}</span>
                            <span className="hint">{plural(c.actions.length, 'action')}</span>
                          </div>
                          <Button
                            variant="text"
                            size="small"
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              openBuilder({ service: svc.service, controller: c.controller });
                            }}
                            aria-label={`add an action to ${svc.service}.${c.controller}`}
                          >
                            <Plus className="size-3.5" aria-hidden />
                            action
                          </Button>
                        </summary>

                        <div className="collapse-content">
                          {c.actions.length === 0 ? (
                            <p className="meta">no actions on this controller yet</p>
                          ) : (
                            <ul className="flex flex-col">
                              {c.actions.map((a) => {
                                const key = `${svc.service}.${c.controller}.${a.action}`;
                                const source = SOURCE_META[a.source] ?? SOURCE_META.seed;
                                const SourceIcon = source.icon;
                                return (
                                  // Not a button: the row is read, and the
                                  // destructive action is its own control, so
                                  // hovering the text never arms a retire.
                                  <li
                                    key={a.action}
                                    className="group grid grid-cols-[auto_minmax(0,9rem)_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-0 rounded-lg px-2 py-1.5 hover:bg-base-200/70"
                                  >
                                    {/* Leading source icon — a status column that
                                        lines up on every row, instead of a pill
                                        repeating the same word 200 times. */}
                                    <span
                                      role="img"
                                      aria-label={source.label}
                                      title={source.label}
                                      className="flex items-center"
                                    >
                                      <SourceIcon className={`size-3.5 ${source.tone}`} aria-hidden />
                                    </span>
                                    {/* The action name is already monospace
                                        and bold — an extra key icon per row
                                        just adds noise. */}
                                    <code className="truncate font-mono text-sm font-semibold">{a.action}</code>
                                    <span className="meta truncate">{a.title || '—'}</span>
                                    <IconButton
                                      aria-label={`retire ${key}`}
                                      title={`Retire ${key} — it stops being grantable`}
                                      size="small"
                                      color="error"
                                      className="opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                                      onClick={() =>
                                        setRetiring({
                                          key,
                                          service: svc.service,
                                          controller: c.controller,
                                          action: a.action,
                                          source: a.source,
                                          title: a.title,
                                        })
                                      }
                                    >
                                      <Trash2 className="size-3.5" aria-hidden />
                                    </IconButton>
                                  </li>
                                );
                              })}
                            </ul>
                          )}
                        </div>
                      </details>
                    );
                  })}
                </div>
              </details>
            );
          })}
        </div>
      )}

      <p className="hint">
        entries are grantable as soon as they appear — no approval step. Use the trash icon on an action to retire it
        (existing grants are kept for audit).
      </p>

      {builder && (
        <ClaimBuilderDialog
          tree={tree}
          initial={builder}
          onClose={() => setBuilder(null)}
          onSubmit={register}
        />
      )}

      {retiring && (
        <Modal
          title={`Retire ${retiring.action}?`}
          description={`${retiring.service} → ${retiring.controller}`}
          onClose={() => !busy && setRetiring(null)}
        >
          <p className="flex items-center gap-2 text-sm">
            <KeyRound className="size-4 text-base-content/40" aria-hidden />
            <code className="kbd kbd-sm">{retiring.key}</code>
            {retiring.title && <span className="meta">{retiring.title}</span>}
          </p>
          <p className="text-sm">
            The claim stops being grantable immediately. Grants already issued are kept for audit but will no longer
            travel in new tokens.
          </p>
          {retiring.source === 'broker' && (
            <Alert severity="warning" icon={<CircleAlert className="size-4" aria-hidden />}>
              This claim is declared by the {retiring.service} client — the next catalog sync will open it again.
            </Alert>
          )}
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="text" size="small" disabled={busy} onClick={() => setRetiring(null)}>
              Cancel
            </Button>
            <Button variant="contained" color="error" size="small" disabled={busy} onClick={() => void confirmRetire()}>
              {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Trash2 className="size-4" aria-hidden />}
              Retire claim
            </Button>
          </div>
        </Modal>
      )}
    </section>
  );
}
