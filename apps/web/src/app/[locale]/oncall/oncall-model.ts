/** What the on-call screen derives from the API answers, without any rendering. */
import type {
  OnCallComplianceCheck,
  OnCallDeployment,
  OnCallPeople,
  OnCallRotation,
} from '@cueq/contracts';
import { addCalendarDays, berlinToday } from '../../../shared/time/calendar-defaults';
import {
  isoInstantToLocalDateTimeInput,
  localDateTimeInputToIsoInstant,
} from '../../../shared/time/datetime-local';

export type Candidate = OnCallPeople['items'][number];

export const ROTATION_TYPES = ['WEEKLY', 'DAILY', 'CUSTOM'] as const;
export const RECENT_CALL_OUT_MS = 30 * 86_400_000;

/** Writes answer with records the screen reloads anyway. */
export const anyAnswer = { parse: () => true as const };

export function managesOnCall(role: string | null): boolean {
  return role === 'TEAM_LEAD' || role === 'SHIFT_PLANNER' || role === 'HR' || role === 'ADMIN';
}

export function isHrRole(role: string | null): boolean {
  return role === 'HR' || role === 'ADMIN';
}

export const personName = (person: { firstName?: string; lastName?: string }) =>
  [person.lastName, person.firstName].filter(Boolean).join(', ');

export function listPath(
  list: 'rotations' | 'deployments',
  unitId: string | null,
  range: { from?: string; to?: string; order?: 'desc' },
): string {
  const query = new URLSearchParams(unitId ? { organizationUnitId: unitId } : {});
  if (range.from) query.set('from', range.from);
  if (range.to) query.set('to', range.to);
  if (range.order) query.set('order', range.order);
  const text = query.toString();
  return `/v1/oncall/${list}${text ? `?${text}` : ''}`;
}

export type RotationState = 'upcoming' | 'running' | 'over';

export function rotationState(
  rotation: { startTime: string; endTime: string },
  now: number,
): RotationState {
  if (Date.parse(rotation.startTime) > now) return 'upcoming';
  return Date.parse(rotation.endTime) > now ? 'running' : 'over';
}

/** A name alone, or with the appointment where one person has several here. */
export function candidateName(candidate: Candidate, all: Candidate[]): string {
  const several = all.filter((other) => other.personId === candidate.personId).length > 1;
  return several ? `${personName(candidate)} (${candidate.label})` : personName(candidate);
}

/** Only what differs from the stored rotation is sent. */
export function rotationChanges(
  rotation: OnCallRotation,
  next: { startTime: string; endTime: string; rotationType: string; note: string },
) {
  const changes: Record<string, string | null> = {};
  if (Date.parse(next.startTime) !== Date.parse(rotation.startTime))
    changes.startTime = next.startTime;
  if (Date.parse(next.endTime) !== Date.parse(rotation.endTime)) changes.endTime = next.endTime;
  if (next.rotationType !== rotation.rotationType) changes.rotationType = next.rotationType;
  if (next.note !== (rotation.note ?? '')) changes.note = next.note || null;
  return changes;
}

/** An end at or before the start is on the following day. */
export function callOutTimes(day: string, start: string, end: string) {
  if (!day || !start || !end) return null;
  const nextDay = end <= start;
  const startTime = localDateTimeInputToIsoInstant(`${day}T${start}`);
  const endTime = localDateTimeInputToIsoInstant(
    `${nextDay ? addCalendarDays(day, 1) : day}T${end}`,
  );
  return startTime && endTime ? { startTime, endTime, nextDay } : null;
}

/** The form of a recorded call-out, as it was saved. */
export function callOutDraft(call: OnCallDeployment) {
  const [day = '', start = ''] = isoInstantToLocalDateTimeInput(call.startTime).split('T');
  const end = isoInstantToLocalDateTimeInput(call.endTime ?? '').split('T')[1] ?? '';
  return {
    day,
    start,
    end,
    place: call.remote ? 'remote' : 'onSite',
    reference: call.ticketReference ?? '',
    description: call.description ?? '',
  };
}

/** Times are sent only when the form changed them, so that seconds on record stay. */
export function callOutChanges(
  call: OnCallDeployment,
  draft: ReturnType<typeof callOutDraft>,
  reason: string,
) {
  const was = callOutDraft(call);
  const moved = draft.day !== was.day || draft.start !== was.start || draft.end !== was.end;
  const times = moved ? callOutTimes(draft.day, draft.start, draft.end) : null;
  if (moved && !times) return null;
  return {
    ...(times ? { startTime: times.startTime, endTime: times.endTime } : {}),
    remote: draft.place === 'remote',
    ticketReference: draft.reference.trim() || null,
    description: draft.description.trim() || null,
    reason: reason.trim(),
  };
}

export function insideRotation(
  rotation: { startTime: string; endTime: string },
  call: { startTime: string; endTime: string },
): boolean {
  return (
    Date.parse(call.startTime) >= Date.parse(rotation.startTime) &&
    Date.parse(call.endTime) <= Date.parse(rotation.endTime)
  );
}

export const rotationDays = (rotation: { startTime: string; endTime: string }) => ({
  first: berlinToday(new Date(rotation.startTime)),
  last: berlinToday(new Date(rotation.endTime)),
});

export type RestAnswer =
  | { kind: 'nothingBefore' }
  | { kind: 'restedBefore' }
  | { kind: 'allowed' | 'tooEarly'; earliest: string };

export function restAnswer(check: OnCallComplianceCheck, nextShiftStart: string): RestAnswer {
  const { compliant, restHoursAfterDeployment: rest, minimumRestHours: minimum } = check;
  // Without any earlier work the API reports no rest at all.
  if (compliant && rest === 0) return { kind: 'nothingBefore' };
  // Allowed with a short rest after the call-out: the full rest had already been taken before.
  if (compliant && rest < minimum) return { kind: 'restedBefore' };
  const lastEnd = check.violations[0]?.context?.deploymentEnd;
  const from = typeof lastEnd === 'string' ? Date.parse(lastEnd) : null;
  const start = from ?? Date.parse(nextShiftStart) - rest * 3_600_000;
  return {
    kind: compliant ? 'allowed' : 'tooEarly',
    earliest: new Date(start + minimum * 3_600_000).toISOString(),
  };
}
