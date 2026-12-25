/** Where a month stands on its way to payroll, and whose turn it is. Display only: the API decides. */
import type { ClosingPeriod, UserProfile } from '@cueq/contracts';

export type Station = 'book' | 'lead' | 'hr' | 'export';
export type StationState = 'done' | 'current' | 'open';
export type Viewer = Pick<UserProfile, 'id' | 'role'>;
type Period = Pick<
  ClosingPeriod,
  | 'organizationUnitId'
  | 'status'
  | 'leadApprovedAt'
  | 'leadApprovedById'
  | 'reopenedAt'
  | 'hrApprovedAt'
  | 'exportRuns'
  | 'corrections'
> &
  Partial<Pick<ClosingPeriod, 'earlyStartAllowed'>>;

export const isHr = ({ role }: Viewer) => role === 'HR' || role === 'ADMIN';

/** A month of the whole university has no team lead who could sign. */
export function stationsOf(period: Period): Station[] {
  return period.organizationUnitId ? ['book', 'lead', 'hr', 'export'] : ['book', 'hr', 'export'];
}

/** Null when the month has been handed to payroll. */
export function currentStation(period: Period): Station | null {
  switch (period.status) {
    case 'OPEN':
      return 'book';
    case 'REVIEW':
      return period.organizationUnitId && !period.leadApprovedAt ? 'lead' : 'hr';
    case 'APPROVED':
      return 'export';
    case 'EXPORTED':
      return null;
  }
}

export function stationState(period: Period, station: Station): StationState {
  const now = currentStation(period);
  const stations = stationsOf(period);
  const distance = now ? stations.indexOf(station) - stations.indexOf(now) : -1;
  return distance < 0 ? 'done' : distance === 0 ? 'current' : 'open';
}

export type NextStep =
  | 'waitForCutoff'
  | 'waitForHrStart'
  | 'startReview'
  | 'sign'
  | 'signInstead'
  | 'waitForHr'
  | 'secondPerson'
  | 'checking'
  | 'clearErrors'
  | 'approve'
  | 'waitForExport'
  | 'export'
  | 'correctionWaits'
  | 'exported';

/** `hasErrors` is null as long as the checks have not answered. */
export function nextStep(period: Period, viewer: Viewer, hasErrors: boolean | null): NextStep {
  const hr = isHr(viewer);
  switch (currentStation(period)) {
    case 'book':
      if (!period.reopenedAt) return 'waitForCutoff';
      return hr ? 'startReview' : 'waitForHrStart';
    case 'lead':
      return hr ? 'signInstead' : 'sign';
    case 'hr':
      if (!hr) return 'waitForHr';
      if (period.organizationUnitId && period.leadApprovedById === viewer.id) return 'secondPerson';
      if (hasErrors === null) return 'checking';
      return hasErrors ? 'clearErrors' : 'approve';
    case 'export':
      return hr ? 'export' : 'waitForExport';
    default:
      return openCorrection(period) ? 'correctionWaits' : 'exported';
  }
}

/** Marks a month in the overview as waiting for the person who looks at it. */
export function isYourTurn(period: Period, viewer: Viewer): boolean {
  return ['startReview', 'sign', 'approve', 'export'].includes(nextStep(period, viewer, false));
}

const DECIDED = ['APPROVED', 'REJECTED', 'CANCELLED'];

export function openCorrection(period: Period) {
  return period.corrections.find(({ status }) => !DECIDED.includes(status));
}

/** Records may be corrected while an approved request of this round has the month in review. */
export function approvedCorrection(period: Period) {
  return period.status === 'REVIEW'
    ? period.corrections.find(({ status }) => status === 'APPROVED')
    : undefined;
}

export const FORMATS = ['CSV_V3', 'XML_V3', 'CSV_V2', 'XML_V2'] as const;

/** The formats payroll has no valid file of yet. */
export function openFormats(period: Pick<Period, 'exportRuns'>) {
  return FORMATS.filter(
    (format) => !period.exportRuns.some((run) => run.format === format && run.isCurrent),
  );
}

export type SideAction =
  | 'startEarly'
  | 'prepare'
  | 'reopen'
  | 'withdraw'
  | 'otherFormat'
  | 'requestCorrection';

/** Everything besides the next step that this person may do now. */
export function sideActions(period: Period, viewer: Viewer): SideAction[] {
  if (!isHr(viewer)) return [];
  const untouched =
    period.exportRuns.length === 0 && !period.leadApprovedAt && !period.hrApprovedAt;
  const allowed: Array<[SideAction, boolean]> = [
    [
      'startEarly',
      Boolean(period.earlyStartAllowed) &&
        viewer.role === 'ADMIN' &&
        period.status === 'OPEN' &&
        !period.reopenedAt,
    ],
    ['prepare', period.status === 'OPEN' || period.status === 'REVIEW'],
    [
      'reopen',
      (period.status === 'REVIEW' || period.status === 'APPROVED') &&
        period.exportRuns.length === 0,
    ],
    ['withdraw', period.status === 'OPEN' && untouched],
    // The API writes another format as long as the numbers have not changed.
    ['otherFormat', period.status === 'EXPORTED' && openFormats(period).length > 0],
    ['requestCorrection', period.status === 'EXPORTED' && !openCorrection(period)],
  ];
  return allowed.filter(([, ok]) => ok).map(([action]) => action);
}
