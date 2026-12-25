/** Resolves bounded, role-aware absence calendar queries without Nest dependencies. */
import { BadRequestException } from '@nestjs/common';
import { AbsenceStatus, Role } from '@cueq/database';
import { TeamCalendarQuerySchema } from '@cueq/contracts';
import { parseRequest } from '../../platform/http/validation/zod-validation.pipe.js';

/** Today's date (YYYY-MM-DD) in the university's time zone, not the server's UTC date. */
export const berlinDate = (now = new Date()): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(now);

/** The web calendar requests one month at a time; a quarter leaves headroom. */
const MAX_TEAM_CALENDAR_DAYS = 93;

export function teamCalendarDateRange(
  start?: string,
  end?: string,
): { startDate: Date; endDate: Date } {
  const query = parseRequest(TeamCalendarQuerySchema, { start, end });
  const [year, month] = berlinDate().split('-').map(Number) as [number, number];
  const startDate = query.start
    ? new Date(query.start.includes('T') ? query.start : `${query.start}T00:00:00.000Z`)
    : new Date(Date.UTC(year, month - 1, 1, 0, 0, 0, 0));
  const endDate = query.end
    ? new Date(query.end.includes('T') ? query.end : `${query.end}T23:59:59.999Z`)
    : new Date(Date.UTC(year, month, 0, 23, 59, 59, 999));

  if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
    throw new BadRequestException('Invalid start or end date.');
  }
  if (startDate > endDate) {
    throw new BadRequestException('start must be on or before end.');
  }
  if (endDate.getTime() - startDate.getTime() > MAX_TEAM_CALENDAR_DAYS * 86_400_000) {
    throw new BadRequestException(`Calendar range must not exceed ${MAX_TEAM_CALENDAR_DAYS} days.`);
  }

  return { startDate, endDate };
}

function mayReadAbsenceDetails(role: Role): boolean {
  return role === Role.TEAM_LEAD || role === Role.HR;
}

export function teamCalendarStatuses(role: Role): AbsenceStatus[] {
  return mayReadAbsenceDetails(role)
    ? [AbsenceStatus.REQUESTED, AbsenceStatus.APPROVED]
    : [AbsenceStatus.APPROVED];
}

/** The days, both included, on which an appointment belongs to a unit. */
export interface UnitDays {
  unitId: string;
  from: string;
  to: string;
}

type AppointmentTerms = {
  employmentStartDate: Date | null;
  employmentEndDate: Date | null;
  terms: Array<{
    effectiveFrom: Date | null;
    effectiveTo: Date | null;
    organizationUnitId: string;
  }>;
};

const isoDay = (date: Date) => date.toISOString().slice(0, 10);
const latest = (...days: string[]) => days.reduce((a, b) => (a > b ? a : b));
const earliest = (...days: string[]) => days.reduce((a, b) => (a < b ? a : b));

export function unitDays(assignment: AppointmentTerms): UnitDays[] {
  const { employmentStartDate: hired, employmentEndDate: left } = assignment;
  return assignment.terms.flatMap((term) => {
    const starts = [term.effectiveFrom, hired].filter((date) => date !== null).map(isoDay);
    const ends = [
      // effectiveTo is exclusive, the employment end date is the last day.
      term.effectiveTo && new Date(term.effectiveTo.getTime() - 1),
      left,
    ]
      .filter((date) => date !== null)
      .map(isoDay);
    const from = starts.sort().at(-1) ?? '0000-01-01';
    const to = ends.sort()[0] ?? '9999-12-31';
    return from <= to ? [{ unitId: term.organizationUnitId, from, to }] : [];
  });
}

/** Joins overlapping and adjacent periods, so a change of hours does not cut an entry in two. */
export function joined(periods: UnitDays[]): UnitDays[] {
  const result: UnitDays[] = [];
  for (const period of [...periods].sort((left, right) => left.from.localeCompare(right.from))) {
    const last = result.at(-1);
    const next = last && new Date(Date.parse(last.to) + 86_400_000);
    if (last && next && (Number.isNaN(next.getTime()) || period.from <= isoDay(next))) {
      if (period.to > last.to) last.to = period.to;
    } else {
      result.push({ ...period });
    }
  }
  return result;
}

/** The parts of an absence that fall on days on which both people belong to the unit. */
export function visibleDays(
  absence: { startDate: Date; endDate: Date; assignment: AppointmentTerms },
  unitId: string,
  viewer: UnitDays[],
  range: { from: string; to: string },
) {
  const inUnit = (periods: UnitDays[]) => joined(periods.filter((days) => days.unitId === unitId));
  return inUnit(viewer).flatMap((own) =>
    inUnit(unitDays(absence.assignment)).flatMap((theirs) => {
      const startDate = latest(own.from, theirs.from, isoDay(absence.startDate));
      const endDate = earliest(own.to, theirs.to, isoDay(absence.endDate));
      return startDate <= endDate && startDate <= range.to && endDate >= range.from
        ? [{ startDate, endDate }]
        : [];
    }),
  );
}

export function toTeamCalendarEntry(
  absence: {
    id: string;
    personId: string;
    assignmentId: string;
    type: string;
    startDate: Date;
    endDate: Date;
    status: AbsenceStatus;
    note: string | null;
    person: { firstName: string; lastName: string };
  },
  role: Role,
) {
  return {
    id: absence.id,
    personId: absence.personId,
    assignmentId: absence.assignmentId,
    personName: `${absence.person.firstName} ${absence.person.lastName}`,
    startDate: absence.startDate.toISOString().slice(0, 10),
    endDate: absence.endDate.toISOString().slice(0, 10),
    status: absence.status,
    visibilityStatus: 'ABSENT' as const,
    ...(mayReadAbsenceDetails(role) ? { type: absence.type } : {}),
    // Notes can hold health data: HR only; team leads get the type.
    ...(role === Role.HR ? { note: absence.note } : {}),
  };
}
