import { useMemo, useState } from 'react';
import { CircleAlert, KeyRound, Loader2, Plus, X } from 'lucide-react';
import { isValidClaimSegment, type CatalogService } from '../../api/client.js';
import { Modal } from '../../components/Modal.js';
import { Alert, Button, IconButton, MenuItem, Select, TextField } from '@mui/material';

/** The value of a select that means "type a new one instead". */
const NEW = '__new__';

interface QueuedClaim {
  key: string;
  title: string;
}

/**
 * Add-claims dialog: walk service → controller → action using what the
 * catalog already knows, or type a brand-new service / controller.
 *
 * Queued claims carry their FULL key at the moment "Add" is pressed, so
 * switching the service afterwards does not silently retarget earlier rows —
 * an admin can register several controllers of the same service in one go.
 */
export function ClaimBuilderDialog({
  tree,
  initial,
  onClose,
  onSubmit,
}: {
  tree: CatalogService[];
  /** Pre-fills the dialog when opened from a service/controller header. */
  initial?: { service?: string; controller?: string };
  onClose: () => void;
  onSubmit: (entries: Array<{ key: string; title?: string }>) => Promise<void>;
}) {
  const services = useMemo(() => tree.map((s) => s.service), [tree]);
  // Default to the first existing service and its first controller — the
  // common case is adding an action to a controller that is already there.
  const firstService = initial?.service ?? services[0] ?? NEW;
  const firstControllers = tree.find((s) => s.service === firstService)?.controllers ?? [];
  const [serviceChoice, setServiceChoice] = useState(firstService);
  const [newService, setNewService] = useState('');
  const [controllerChoice, setControllerChoice] = useState(initial?.controller ?? firstControllers[0]?.controller ?? NEW);
  const [newController, setNewController] = useState('');
  const [queue, setQueue] = useState<QueuedClaim[]>([]);
  const [action, setAction] = useState('');
  const [title, setTitle] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const existingService = tree.find((s) => s.service === serviceChoice);
  const isNewService = !existingService;
  const service = isNewService ? newService.trim() : serviceChoice;
  const controllers = existingService?.controllers.map((c) => c.controller) ?? [];
  // A brand-new service cannot have existing controllers, so the controller
  // is necessarily new there too.
  const isNewController = isNewService || controllerChoice === NEW;
  const controller = isNewController ? newController.trim() : controllerChoice;
  const prefix = service && controller ? `${service}.${controller}` : '';

  const catalogKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const svc of tree) {
      for (const c of svc.controllers) {
        for (const a of c.actions) keys.add(`${svc.service}.${c.controller}.${a.action}`);
      }
    }
    return keys;
  }, [tree]);

  function pickService(value: string) {
    setServiceChoice(value);
    // Land on the new service's first controller so "add action" works with
    // one click; an empty/new service falls back to the new-controller input.
    setControllerChoice(tree.find((s) => s.service === value)?.controllers[0]?.controller ?? NEW);
    setNewController('');
    setError(null);
  }

  function addAction() {
    setError(null);
    const slug = action.trim();
    const label = title.trim();
    if (!service) return setError('choose a service first');
    if (isNewService) {
      if (!isValidClaimSegment(service)) {
        return setError('service name: lowercase letters, digits, "_" or "-" only');
      }
      if (services.includes(service)) {
        return setError(`'${service}' already exists — pick it from the list`);
      }
    }
    if (!controller) return setError('choose or name a controller first');
    if (isNewController) {
      if (!isValidClaimSegment(controller)) {
        return setError('controller name: lowercase letters, digits, "_" or "-" only');
      }
      if (controllers.includes(controller)) {
        return setError(`'${controller}' already exists in ${service} — pick it from the list`);
      }
    }
    if (!slug) return setError('type the action name');
    if (!isValidClaimSegment(slug)) {
      return setError('action name: lowercase letters, digits, "_" or "-" only');
    }

    const key = `${service}.${controller}.${slug}`;
    if (catalogKeys.has(key)) return setError(`${key} is already in the catalog`);
    if (queue.some((q) => q.key === key)) return setError(`${key} is already queued`);

    setQueue((q) => [...q, { key, title: label }]);
    setAction('');
    setTitle('');
  }

  async function register() {
    if (queue.length === 0) return setError('add at least one action');
    setBusy(true);
    try {
      await onSubmit(queue.map((q) => ({ key: q.key, title: q.title || undefined })));
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <Modal
      title="Add claims"
      description="Actions become grantable as soon as they are registered — no approval step."
      onClose={onClose}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex w-full flex-col gap-1">
          <span className="label-text">Service</span>
          <Select
            size="small"
            fullWidth
            value={isNewService ? NEW : serviceChoice}
            onChange={(e) => pickService(e.target.value as string)}
          >
            {services.map((s) => (
              <MenuItem key={s} value={s}>
                {s}
              </MenuItem>
            ))}
            <MenuItem value={NEW}>+ New service…</MenuItem>
          </Select>
          {isNewService && (
            <TextField
              size="small"
              className="mt-2 w-full font-mono"
              placeholder="new service, e.g. billing"
              value={newService}
              onChange={(e) => {
                setNewService(e.target.value);
                setError(null);
              }}
              slotProps={{ input: { autoComplete: 'off' } }}
            />
          )}
        </div>

        <div className="flex w-full flex-col gap-1">
          <span className="label-text">Controller</span>
          <Select
            size="small"
            fullWidth
            value={isNewController ? NEW : controllerChoice}
            onChange={(e) => {
              setControllerChoice(e.target.value as string);
              setError(null);
            }}
            disabled={isNewService}
            title={isNewService ? 'a new service starts with a new controller' : undefined}
          >
            {controllers.map((c) => (
              <MenuItem key={c} value={c}>
                {c}
              </MenuItem>
            ))}
            <MenuItem value={NEW}>+ New controller…</MenuItem>
          </Select>
          {isNewController && (
            <TextField
              size="small"
              className="mt-2 w-full font-mono"
              placeholder={isNewService ? 'new controller, e.g. invoices' : `new controller in ${service}`}
              value={newController}
              onChange={(e) => {
                setNewController(e.target.value);
                setError(null);
              }}
              slotProps={{ input: { autoComplete: 'off' } }}
            />
          )}
        </div>
      </div>

      <div className="rounded-lg border border-base-300 bg-base-200/40 p-3 flex flex-col gap-2">
        <span className="label-text font-medium">Actions</span>
        <div className="flex flex-wrap gap-2">
          <TextField
            size="small"
            className="min-w-40 flex-1 font-mono"
            placeholder="action, e.g. export"
            value={action}
            onChange={(e) => {
              setAction(e.target.value);
              setError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                addAction();
              }
            }}
            slotProps={{ input: { autoComplete: 'off', 'aria-label': 'action name' } }}
          />
          <TextField
            size="small"
            className="min-w-40 flex-1"
            placeholder="title (optional)"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                addAction();
              }
            }}
            slotProps={{ input: { autoComplete: 'off', 'aria-label': 'action title' } }}
          />
          <Button type="button" variant="contained" color="primary" size="small" onClick={addAction}>
            <Plus className="size-4" aria-hidden />
            Add
          </Button>
        </div>
        <p className="hint flex items-center gap-1.5 font-mono">
          <KeyRound className="size-3.5" aria-hidden />
          {prefix ? `${prefix}.${action.trim() || '…'}` : 'choose a service and controller to build the key'}
        </p>
      </div>

      {queue.length > 0 && (
        <ul className="flex flex-col gap-1.5" aria-label="queued claims">
          {queue.map((q) => (
            <li key={q.key} className="flex items-center justify-between gap-2 rounded-lg border border-success/40 bg-success/10 px-2.5 py-1.5">
              <div className="flex min-w-0 items-center gap-2">
                <KeyRound className="size-3.5 shrink-0 text-success" aria-hidden />
                <code className="truncate text-sm">{q.key}</code>
                {q.title && <span className="meta truncate">{q.title}</span>}
              </div>
              <IconButton
                aria-label={`remove ${q.key}`}
                size="small"
                onClick={() => setQueue((items) => items.filter((i) => i.key !== q.key))}
              >
                <X className="size-3.5" aria-hidden />
              </IconButton>
            </li>
          ))}
        </ul>
      )}

      {error && (
        <Alert severity="error" role="alert" icon={<CircleAlert className="size-4" aria-hidden />}>
          {error}
        </Alert>
      )}

      {/* modal-action supplies the right-aligned footer row; mt-0 because
          the body's own gap already spaces it. */}
      <div className="mt-4 flex justify-end gap-2">
        <Button type="button" variant="text" size="small" onClick={onClose}>
          Cancel
        </Button>
        <Button type="button" variant="contained" size="small" disabled={busy || queue.length === 0} onClick={() => void register()}>
          {busy ? (
            <Loader2 className="size-4 animate-spin" aria-hidden />
          ) : (
            <Plus className="size-4" aria-hidden />
          )}
          {queue.length === 0 ? 'Register claims' : `Register ${queue.length} claim${queue.length === 1 ? '' : 's'}`}
        </Button>
      </div>
    </Modal>
  );
}
