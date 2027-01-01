import { useEffect, useState } from 'react';
import { CheckSquare, IdCard, KeyRound, PackagePlus } from 'lucide-react';
import { api, type RoleView } from '../api/client.js';
import { useToast } from './Toasts.js';
import { Modal } from './Modal.js';
import { Tabs } from './Tabs.js';
import { ClaimTreePicker } from './ClaimTreePicker.js';
import { Button, Chip, CircularProgress } from '@mui/material';

/**
 * BulkActionsModal — operations on the checked user set, as tabs inside a
 * modal (docs/15 UX pass) instead of a stacked panel below the grid:
 *
 * - Direct claims: add the selected keys to every selected user's direct pattern
 * - Assign roles: curated collections to every selected user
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
  const [allRoles, setAllRoles] = useState<RoleView[] | null>(null);

  // role list loads once, when the roles tab is first opened
  useEffect(() => {
    if (tab !== 'roles' || allRoles !== null) return;
    let cancelled = false;
    api.roles()
      .then((rs) => !cancelled && setAllRoles(rs))
      .catch((e) => {
        if (cancelled) return;
        toast((e as Error).message, 'error');
        setAllRoles([]);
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
      const outcomes = await Promise.allSettled(userIds.map(async (userId) => {
        const current = await api.effectiveClaims(userId);
        const baseline = current.directClaims;
        const wanted = normalizePattern([...baseline, ...bulkKeys]);
        const namespaces = [...new Set([...baseline, ...wanted].map((key) => key.split('.')[0]!))];
        for (const namespace of namespaces) {
          const expectedClaims = baseline.filter((key) => key.split('.')[0] === namespace);
          const claimKeys = wanted.filter((key) => key.split('.')[0] === namespace);
          if (!samePattern(expectedClaims, claimKeys)) {
            await api.setDirectClaims(userId, namespace, claimKeys, expectedClaims, 'admin console bulk direct grants');
          }
        }
        return userId;
      }));
      const succeeded = outcomes.filter((result) => result.status === 'fulfilled').length;
      const failed = outcomes.filter((result) => result.status === 'rejected');
      toast(
        `direct claims updated for ${succeeded} of ${userIds.length} user(s)` +
          (failed.length ? ` — ${failed.length} skipped` : ''),
        succeeded > 0 ? 'ok' : 'error',
      );
      if (succeeded > 0) {
        setBulkKeys([]);
        onDone();
      }
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function bulkAssign(r: RoleView) {
    setBusy(true);
    try {
      const res = await api.assignRole(r.id, userIds);
      toast(
        res.assigned > 0
          ? `${r.name} assigned to ${res.assigned} user(s)${res.skipped.length ? `, ${res.skipped.length} skipped` : ''}`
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
                Direct claims
              </span>
            ),
            content: (
              <div className="flex flex-col gap-3">
                <ClaimTreePicker
                  label="Claim keys"
                  help="add these keys to each user's direct pattern; role and group sources are not changed"
                  selected={bulkKeys}
                  onChange={setBulkKeys}
                />
                {/* staged-keys action bar: the selection size travels with the
                    button so the admin sees what one click will touch */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-base-200 pt-3">
                  <p className="hint">
                    {bulkKeys.length === 0
                      ? 'pick keys in the tree to enable the update'
                      : `will add ${bulkKeys.length} key${bulkKeys.length === 1 ? '' : 's'} to each user's direct pattern`}
                  </p>
                  <Button
                    variant="contained"
                    size="small"
                    className="gap-2"
                    disabled={busy || bulkKeys.length === 0}
                    onClick={() => void bulkGrant()}
                  >
                    <CheckSquare className="size-4" aria-hidden />
                    Add to direct grants
                  </Button>
                </div>
              </div>
            ),
          },
          {
            key: 'roles',
            label: (
              <span className="flex items-center gap-1.5">
                <IdCard className="size-4" aria-hidden />
                Assign roles
              </span>
            ),
            content: (
              <div className="flex flex-col gap-3">
                <p className="hint">
                  a role's keys union with each user's other sources at mint time; users must hold the
                  role's namespace — skips are reported per user
                </p>
                {allRoles === null ? (
                  <div className="flex justify-center py-8" aria-label="loading">
                    <CircularProgress size={20} />
                  </div>
                ) : allRoles.length === 0 ? (
                  <p className="hint">no roles defined yet — create one on the Roles page</p>
                ) : (
                  <div className="flex flex-col gap-2">
                    {allRoles.map((r) => (
                      <div
                        key={r.id}
                        className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-base-200 bg-base-100 px-3 py-2.5"
                      >
                        <div className="min-w-0">
                          <p className="flex items-center gap-2 text-sm font-medium">
                            {r.name}
                            <Chip size="small" label={`${r.claims.length} claims`} />
                            <Chip size="small" variant="outlined" className="font-mono" label={r.namespace} />
                          </p>
                          <p className="hint truncate">
                            {r.claims.join(' · ')}{r.description ? ` — ${r.description}` : ''}
                          </p>
                        </div>
                        <Button variant="outlined" size="small" className="shrink-0 gap-1.5" disabled={busy} onClick={() => void bulkAssign(r)}>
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

function normalizePattern(keys: string[]): string[] {
  const unique = [...new Set(keys)].sort();
  return unique.filter((key) => !unique.some((ancestor) => ancestor !== key && key.startsWith(`${ancestor}.`)));
}

function samePattern(a: string[], b: string[]): boolean {
  return JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
}
