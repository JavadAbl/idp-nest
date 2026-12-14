import type { LucideIcon } from 'lucide-react';
import { AlertTriangle, BadgeCheck, BadgeHelp, CircleSlash, Clock } from 'lucide-react';

/**
 * StatusBadge — the single status→tone vocabulary in the console
 * (docs/15 §5). Every status string the console renders (user
 * provenance, catalog state, session/audit tones) maps to one tone
 * here; pages must not keep private `*_TONE` maps. Tones ride daisyUI
 * semantic classes only, so dark mode follows the theme vars.
 */

/** Tone → daisyUI badge class. Keep in sync with the tokens doc. */
const TONE_CLASS = {
  success: 'badge-success',
  warning: 'badge-warning',
  error: 'badge-error',
  info: 'badge-info',
  primary: 'badge-primary',
  neutral: 'badge-ghost',
} as const;

export type Tone = keyof typeof TONE_CLASS;

/** Every status key the console knows, with label + tone + icon. */
const STATUS: Record<string, { label: string; tone: Tone; icon?: LucideIcon }> = {
  // Catalog / claim state (Users effective-permissions table, Catalog page)
  approved: { label: 'approved', tone: 'success', icon: BadgeCheck },
  pending: { label: 'pending', tone: 'warning', icon: Clock },
  retired: { label: 'retired', tone: 'error', icon: CircleSlash },
  absent: { label: 'absent', tone: 'neutral', icon: BadgeHelp },
  // Grant provenance (Users effective-permissions table)
  admin: { label: 'admin', tone: 'info' },
  'group-rule': { label: 'group rule', tone: 'success' },
  broker: { label: 'broker', tone: 'warning' },
  bundle: { label: 'bundle', tone: 'primary' },
  // User account state
  active: { label: 'active', tone: 'success' },
  disabled: { label: 'disabled', tone: 'neutral', icon: CircleSlash },
  locked: { label: 'locked', tone: 'warning', icon: AlertTriangle },
  // Session state (Sessions / Security pages)
  online: { label: 'online', tone: 'success' },
  offline: { label: 'offline', tone: 'neutral' },
  revoked: { label: 'revoked', tone: 'error' },
  // Client status (Clients page)
  enabled: { label: 'enabled', tone: 'success' },
};

export function StatusBadge({
  status,
  size = 'sm',
  fallback,
  title,
}: {
  status: string;
  size?: 'xs' | 'sm';
  /** shown when the status key is unknown; defaults to the raw string */
  fallback?: string;
  title?: string;
}) {
  const def = STATUS[status];
  const label = def?.label ?? fallback ?? status;
  const Icon = def?.icon;
  return (
    <span
      className={`badge badge-${size} ${TONE_CLASS[def?.tone ?? 'neutral']}`}
      title={title}
    >
      {Icon && <Icon className="h-3 w-3" aria-hidden />}
      {label}
    </span>
  );
}
