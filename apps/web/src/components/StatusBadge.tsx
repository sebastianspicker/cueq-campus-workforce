import { useTranslations } from 'next-intl';

/** done = finished, due = someone has to act, error = stopped or failed, waiting = everything else. */
type BadgeState = 'done' | 'due' | 'error' | 'waiting';

const STATES: Record<string, BadgeState> = {
  APPROVED: 'done',
  PUBLISHED: 'done',
  CLOSED: 'done',
  EXPORTED: 'done',
  COMPLETED: 'done',
  ACTIVE: 'done',
  OK: 'done',
  PASS: 'done',
  ESCALATED: 'due',
  OVERDUE: 'due',
  WARNING: 'due',
  REJECTED: 'error',
  FAILED: 'error',
  ERROR: 'error',
  FAIL: 'error',
};

/** Shows a status in words; an unknown code is shown as it is rather than hidden. */
export function StatusBadge({
  status,
  state,
  label,
}: {
  status: string;
  state?: BadgeState;
  label?: string;
}) {
  const t = useTranslations('app.status');
  const resolved = state ?? STATES[status] ?? 'waiting';
  return (
    <span className={`cq-badge cq-badge-${resolved}`}>
      {label ?? (t.has(status) ? t(status) : status)}
    </span>
  );
}
