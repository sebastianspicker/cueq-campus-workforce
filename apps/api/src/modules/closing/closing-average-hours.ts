/** Finds people whose average weekly hours exceed the limit over the weeks before a period's end. */
import { AbsenceStatus, AbsenceType } from '@cueq/database';
import { MAX_BOOKING_DURATION_MS } from '@cueq/contracts';
import {
  evaluateAverageWorkingTime,
  isKnownHoliday,
  WORKING_TIME_CATEGORIES,
  type ChecklistFinding,
} from '@cueq/domain';
import { getWorkingTimeRules } from '@cueq/policy';
import type { PrismaService } from '../../persistence/prisma.service.js';
import { utcSql } from '../../application/authorization/current-staff.js';
import { boundaryInstant } from '../../application/time/month-boundaries.js';
import { berlinDate, inclusivePeriodEndToExclusive } from '../attendance/public.js';

const DAY_MS = 86_400_000;

type AverageHoursDb = Pick<PrismaService, '$queryRaw' | 'absence' | 'employmentTerm'>;

/** One finding per person above the average; a warning only, because time off can still follow. */
export async function averageWorkingTimeFindings(
  db: AverageHoursDb,
  period: { periodStart: Date; periodEnd: Date },
  population: { personIds: string[]; assignmentIds: string[] },
): Promise<ChecklistFinding[]> {
  if (population.personIds.length === 0) return [];

  const { maxHoursRule } = getWorkingTimeRules(berlinDate(period.periodStart));
  const to = inclusivePeriodEndToExclusive(period.periodEnd);
  const from = new Date(to.getTime() - maxHoursRule.averagingWeeks * 7 * DAY_MS);
  // Work counts between the same month edges as in the time accounts.
  const workedFrom = boundaryInstant(from);
  const workedUntil = boundaryInstant(to);
  const [workedRows, absences, terms] = await Promise.all([
    db.$queryRaw<Array<{ personId: string; workedMinutes: number }>>`
      SELECT booking."personId" AS "personId",
             (SUM(EXTRACT(EPOCH FROM (
               LEAST(booking."endTime", ${utcSql(workedUntil)})
               - GREATEST(booking."startTime", ${utcSql(workedFrom)})
             ))) / 60)::double precision AS "workedMinutes"
      FROM "bookings" AS booking
      INNER JOIN "time_types" AS time_type ON time_type."id" = booking."timeTypeId"
      WHERE booking."personId" = ANY(${population.personIds})
        AND booking."endTime" > ${utcSql(workedFrom)}
        AND booking."startTime" < ${utcSql(workedUntil)}
        AND booking."endTime" - booking."startTime"
          <= ${MAX_BOOKING_DURATION_MS / 3_600_000}::integer * INTERVAL '1 hour'
        AND time_type."category"::text = ANY(${[...WORKING_TIME_CATEGORIES]})
      GROUP BY booking."personId"
    `,
    db.absence.findMany({
      where: {
        personId: { in: population.personIds },
        status: AbsenceStatus.APPROVED,
        // Time off in lieu is what balances long weeks, so its days stay in the average.
        type: { notIn: [AbsenceType.COMP_TIME, AbsenceType.FLEX_DAY] },
        startDate: { lt: to },
        endDate: { gte: from },
      },
      select: { personId: true, startDate: true, endDate: true },
    }),
    db.employmentTerm.findMany({
      where: {
        assignmentId: { in: population.assignmentIds },
        AND: [
          { OR: [{ effectiveFrom: null }, { effectiveFrom: { lt: to } }] },
          { OR: [{ effectiveTo: null }, { effectiveTo: { gt: period.periodStart } }] },
        ],
      },
      select: {
        assignment: { select: { personId: true } },
        holidayCalendar: { select: { id: true, holidayDates: true, region: true } },
      },
    }),
  ]);

  // The law counts Monday to Saturday; Sundays never enter the average.
  const workdays = Array.from(
    { length: maxHoursRule.averagingWeeks * 7 },
    (_, index) => new Date(from.getTime() + index * DAY_MS),
  )
    .filter((day) => day.getUTCDay() !== 0)
    .map((day) => day.getTime());
  const holidaysByCalendar = new Map<string, Set<number>>();
  const calendarByPerson = new Map<string, Set<number>>();
  for (const { assignment, holidayCalendar } of terms) {
    let holidays = holidaysByCalendar.get(holidayCalendar.id);
    if (!holidays) {
      holidays = new Set(
        workdays.filter((day) =>
          isKnownHoliday(holidayCalendar, new Date(day).toISOString().slice(0, 10)),
        ),
      );
      holidaysByCalendar.set(holidayCalendar.id, holidays);
    }
    calendarByPerson.set(assignment.personId, holidays);
  }
  const absencesByPerson = new Map<string, typeof absences>();
  for (const absence of absences) {
    const list = absencesByPerson.get(absence.personId) ?? [];
    list.push(absence);
    absencesByPerson.set(absence.personId, list);
  }

  return workedRows.flatMap(({ personId, workedMinutes }) => {
    const holidays = calendarByPerson.get(personId);
    const own = absencesByPerson.get(personId) ?? [];
    const excusedDays = workdays.filter(
      (day) =>
        holidays?.has(day) ||
        own.some(
          (absence) => absence.startDate.getTime() <= day && day <= absence.endDate.getTime(),
        ),
    ).length;
    const warning = evaluateAverageWorkingTime({ workedMinutes, excusedDays }, maxHoursRule);
    return warning ? [{ reason: warning.code, message: warning.message, personId }] : [];
  });
}
