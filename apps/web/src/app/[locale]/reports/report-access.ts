/** What to ask for and from whom; the API enforces access and small groups in every case. */
import { monthBounds } from '../../../shared/time/calendar-defaults';

const OVERSIGHT_ROLES = new Set(['HR', 'ADMIN', 'DATA_PROTECTION', 'WORKS_COUNCIL']);
const OVERTIME_ROLES = new Set(['HR', 'ADMIN']);

export function canSeeOversight(role: string | undefined): boolean {
  return role !== undefined && OVERSIGHT_ROLES.has(role);
}

export function canSeeOvertime(role: string | undefined): boolean {
  return role !== undefined && OVERTIME_ROLES.has(role);
}

export interface ReportRange {
  /** YYYY-MM */
  from: string;
  /** YYYY-MM, included */
  to: string;
  unitId: string;
  unitName: string;
}

export function reportQuery({ from, to, unitId }: Omit<ReportRange, 'unitName'>): string {
  return new URLSearchParams({
    from: monthBounds(from).first,
    to: monthBounds(to).last,
    ...(unitId ? { organizationUnitId: unitId } : {}),
  }).toString();
}
