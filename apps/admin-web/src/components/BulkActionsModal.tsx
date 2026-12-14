import { useEffect, useState } from 'react';
import { CheckSquare, KeyRound, Package, PackagePlus } from 'lucide-react';
import { api, type BundleView } from '../api/client.js';
import { useToast } from './Toasts.js';
import { Modal } from './Modal.js';
import { Tabs } from './Tabs.js';
import { ClaimTreePicker } from './ClaimTreePicker.js';
import { Button, Chip, CircularProgress } from '@mui/material';

/**
 * BulkActionsModal — operations on the checked user set, as tabs inside a
 * modal (docs/15 UX pass) instead of a stacked panel below the grid:
 *
 * - Grant claims: pick catalog keys, grant to every selected user
 * - Assign bundles: curated collections to every selected user
 *
 * The modal is size xl because the claim tree needs the width.
 */

export function BulkActionsModal({
  userIds,
  onDone,
  onClose,
}: {
  userIds: string[];
  /** called after a successful bulk action with the count applied */
  onDone: () => void;
  onClose: () => void;
}) {
  const { toast } = useToast();
  const [tab, setTab] = useState('claims');
  const [busy, setBusy] = useState(false);
  const [bulkKeys, setBulkKeys] = useState<string[]>([]);
  const [allBundles, setAllBundles] = useState<BundleView[] | null>(null);

  // bundle list loads once, when the bundles tab is first opened
  useEffect(() => {
    if (tab !== 'bundles' || allBundles !== null) return;
    let cancelled = false;
    api.bundles()
      .then((bs) => !cancelled && setAllBundles(bs))
      .catch((e) => {
        if (cancelled) return;
        toast((e as Error).message, 'error');
        setAllBundles([]);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  async function bulkGrant() {
    if (userIds.length === 0 || bulkKeys.length === 0) return;
    setBusy(true);
    try {
      // one call per key: bulkGrantClaim takes a single claim, and the
      // picker offers several — sequential keeps the skip accounting honest.
      const perKey = await Promise.all(
        bulkKeys.map((key) => api.bulkGrantClaim(userIds, key).then((res) => ({ key, res }))),
      );
      const granted = perKey.filter((p) => p.res.granted > 0);
      const skipped = perKey.flatMap((p) => p.res.skipped.map((s) => ({ ...s, key: p.key })));
      toast(
        `granted ${granted.map((g) => g.key).join(', ')} to ${userIds.length} user(s)` +
          (skipped.length ? ` — ${skipped.length} skipped` : ''),
        granted.length > 0 ? 'ok' : 'error',
      );
      setBulkKeys([]);
      onDone();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function bulkAssign(b: BundleView) {
    setBusy(true);
    try {
      const res = await api.assignBundle(b.id, userIds);
      toast(
        res.assigned > 0
          ? `${b.name} assigned to ${res.assigned} user(s)${res.skipped.length ? `, ${res.skipped.length} skipped` : ''}`
          : `skipped: ${res.skipped[0]?.reason ?? 'nothing assigned'}`,
        res.assigned > 0 ? 'ok' : 'error',
      );
      onDone();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={`Bulk actions — ${userIds.length} user${userIds.length === 1 ? '' : 's'} selected`}
      description="applies to every checked user on this page"
      size="xl"
      onClose={onClose}
    >
      <Tabs
        active={tab}
        onChange={setTab}
        tabs={[
          {
            key: 'claims',
            label: (
              <span className="flex items-center gap-1.5">
                <KeyRound className="size-4" aria-hidden />
                Grant claims
              </span>
            ),
            content: (
              <div className="flex flex-col gap-3">
                <ClaimTreePicker
                  label="Claim keys"
                  help="every checked key is granted to all selected users — service/controller rows are wildcards"
                  selected={bulkKeys}
                  onChange={setBulkKeys}
                />
                {/* staged-keys action bar: the selection size travels with the
                    button so the admin sees what one click will touch */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-base-200 pt-3">
                  <p className="hint">
                    {bulkKeys.length === 0
                      ? 'pick keys in the tree to enable the grant'
                      : `will grant ${bulkKeys.length} key${bulkKeys.length === 1 ? '' : 's'} to ${userIds.length} user${userIds.length === 1 ? '' : 's'}`}
                  </p>
                  <Button
                    variant="contained"
                    size="small"
                    className="gap-2"
                    disabled={busy || bulkKeys.length === 0}
                    onClick={() => void bulkGrant()}
                  >
                    <CheckSquare className="size-4" aria-hidden />
                    Grant to selected
                  </Button>
                </div>
              </div>
            ),
          },
          {
            key: 'bundles',
            label: (
              <span className="flex items-center gap-1.5">
                <Package className="size-4" aria-hidden />
                Assign bundles
              </span>
            ),
            content: (
              <div className="flex flex-col gap-3">
                <p className="hint">
                  a bundle's keys union with each user's direct grants at mint time; users must hold every
                  namespace the bundle draws from — skips are reported per user
                </p>
                {allBundles === null ? (
                  <div className="flex justify-center py-8" aria-label="loading">
                    <CircularProgress size={20} />
                  </div>
                ) : allBundles.length === 0 ? (
                  <p className="hint">no bundles defined yet — create one on the Bundles page</p>
                ) : (
                  <div className="flex flex-col gap-2">
                    {allBundles.map((b) => (
                      <div
                        key={b.id}
                        className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-base-200 bg-base-100 px-3 py-2.5"
                      >
                        <div className="min-w-0">
                          <p className="flex items-center gap-2 text-sm font-medium">
                            {b.name}
                            <Chip size="small" label={`${b.claims.length} claims`} />
                          </p>
                          <p className="hint truncate">
                            {b.claims.join(' · ')}{b.description ? ` — ${b.description}` : ''}
                          </p>
                        </div>
                        <Button variant="outlined" size="small" className="shrink-0 gap-1.5" disabled={busy} onClick={() => void bulkAssign(b)}>
                          <PackagePlus className="size-4" aria-hidden />
                          Assign
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ),
          },
        ]}
      />
    </Modal>
  );
}
