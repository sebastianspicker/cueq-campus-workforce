/** Counts the days of planned leave again when working days or holidays change. */
import { ConflictException, Inject, Injectable } from '@nestjs/common';
import { AbsenceStatus, type Prisma } from '@cueq/database';
import { countAssignmentWorkingDays } from '@cueq/domain';
import type {
  AbsenceDaysInput,
  AbsenceDaysPort,
  RecountedAbsence,
} from '../../application/ports/absence-days.port.js';
import { AuditHelper } from '../audit/public.js';
import { requiredHolidays } from '../people/public.js';

export const isoDay = (date: Date): string => date.toISOString().slice(0, 10);
export const addDays = (date: Date, days: number): Date =>
  new Date(date.getTime() + days * 86_400_000);

/** The days from `from` to `to` that have a term, each with the term that applies; gaps are left out. */
export async function coveredSegments(
  tx: Prisma.TransactionClient,
  assignmentId: string,
  from: Date,
  to: Date,
) {
  const terms = await tx.employmentTerm.findMany({
    where: {
      assignmentId,
      AND: [
        { OR: [{ effectiveFrom: null }, { effectiveFrom: { lte: to } }] },
        { OR: [{ effectiveTo: null }, { effectiveTo: { gt: from } }] },
      ],
    },
    include: { holidayCalendar: true },
    orderBy: [{ effectiveFrom: { sort: 'asc', nulls: 'first' } }, { id: 'asc' }],
  });
  return terms.flatMap((term) => {
    const start = term.effectiveFrom && term.effectiveFrom > from ? term.effectiveFrom : from;
    // effectiveTo is exclusive.
    const last = term.effectiveTo ? new Date(term.effectiveTo.getTime() - 1) : to;
    const end = new Date(isoDay(last < to ? last : to));
    return start <= end
      ? [{ term, organizationUnitId: term.organizationUnitId, from: start, to: end }]
      : [];
  });
}

/** The appointment terms that apply to the days from `from` to `to`, both included. */
export async function termSegments(
  tx: Prisma.TransactionClient,
  assignmentId: string,
  from: Date,
  to: Date,
) {
  const segments = await coveredSegments(tx, assignmentId, from, to);
  const covered = segments.reduce(
    (days, segment) => days + (segment.to.getTime() - segment.from.getTime()) / 86_400_000 + 1,
    0,
  );
  // An uncovered day would have no unit whose closing period could be checked.
  if (covered < (to.getTime() - from.getTime()) / 86_400_000 + 1) {
    throw new ConflictException({
      code: 'ASSIGNMENT_NOT_EFFECTIVE',
      message: 'Appointment does not cover the requested interval.',
    });
  }
  return segments;
}

/** Working days from `from` to `to`, each counted with the term that applies on it. */
export async function countAppointmentDays(
  tx: Prisma.TransactionClient,
  assignmentId: string,
  from: Date,
  to: Date,
): Promise<number> {
  const segments = await termSegments(tx, assignmentId, from, to);
  return segments.reduce(
    (sum, segment) =>
      sum +
      countAssignmentWorkingDays({
        startDate: isoDay(segment.from),
        endDate: isoDay(segment.to),
        workingDays: segment.term.workingDays,
        holidayDates: requiredHolidays(
          segment.term.holidayCalendar,
          isoDay(segment.from),
          isoDay(segment.to),
        ),
      }),
    0,
  );
}

@Injectable()
export class AbsenceDaysService implements AbsenceDaysPort {
  constructor(@Inject(AuditHelper) private readonly audit: AuditHelper) {}

  async recount(tx: Prisma.TransactionClient, input: AbsenceDaysInput) {
    const absences = await tx.absence.findMany({
      where: {
        assignmentId: input.assignmentId,
        status: { in: [AbsenceStatus.REQUESTED, AbsenceStatus.APPROVED] },
        startDate: { gte: input.from },
      },
      select: { id: true, startDate: true, endDate: true, days: true },
      orderBy: [{ startDate: 'asc' }, { id: 'asc' }],
    });
    const changed: RecountedAbsence[] = [];
    for (const { id, startDate, endDate, days: stored } of absences) {
      const from = startDate.toISOString().slice(0, 10);
      const to = endDate.toISOString().slice(0, 10);
      const days = countAssignmentWorkingDays({
        startDate: from,
        endDate: to,
        workingDays: input.workingDays,
        holidayDates: requiredHolidays(input.holidayCalendar, from, to),
      });
      const previousDays = stored.toNumber();
      if (days === previousDays) continue;
      await tx.absence.update({ where: { id }, data: { days } });
      await this.audit.appendAudit(
        {
          actorId: input.actorId,
          action: 'ABSENCE_DAYS_RECOUNTED',
          entityType: 'Absence',
          entityId: id,
          before: { days: previousDays },
          after: { days },
        },
        tx,
      );
      changed.push({ id, startDate, endDate, previousDays, days });
    }
    return changed;
  }
}
