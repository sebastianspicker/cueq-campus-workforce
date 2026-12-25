export interface AssignmentOption {
  id: string;
  label: string;
  legacy: boolean;
  active: boolean;
}

/** Never infer uniqueness from an incomplete page, or silently pick the first option. */
export function chooseAssignment(
  items: AssignmentOption[],
  selectedId: string | null,
  nextCursor: string | null,
): string | null {
  if (selectedId && items.some((item) => item.id === selectedId)) return selectedId;
  if (nextCursor) return null;
  const active = items.filter((item) => item.active);
  return active.length === 1 ? (active[0]?.id ?? null) : null;
}

const ABOUT_ONE_APPOINTMENT = ['dashboard', 'bookings', 'leave', 'team-calendar', 'approvals'];
/** Planning screens also manage whole units; employees only see their own duty there. */
const OWN_FOR_EMPLOYEES = ['roster', 'oncall'];

/** Whether the page shows or sends nothing without a chosen appointment. */
export function needsAssignment(pathname: string, locale: string, role: string | null): boolean {
  const page = pathname.startsWith(`/${locale}/`) ? pathname.split('/')[2] : undefined;
  if (!page) return false;
  return (
    ABOUT_ONE_APPOINTMENT.includes(page) ||
    (role === 'EMPLOYEE' && OWN_FOR_EMPLOYEES.includes(page))
  );
}
