/** Builds the caller's own week from bookings, appointment terms, absences and calculated accounts. */
import { Inject, Injectable } from '@nestjs/common';
import { WeekQuerySchema, type WeekPlan } from '@cueq/contracts';
import { AbsenceStatus, WorkflowStatus } from '@cueq/database';
import { MAX_RUNNING_BOOKING_MS } from '../../persistence/queries/booking-overlap.js';
import { isKnownHoliday, isWorkingTimeCategory } from '@cueq/domain';
import { PrismaService } from '../../persistence/prisma.service.js';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import { parseRequest } from '../../platform/http/validation/zod-validation.pipe.js';
import { AssignmentHelper, PersonHelper } from '../people/public.js';
import { addDays, berlinDate, berlinMidnight, isoWeek } from './berlin-day.js';
import { toBookingDto } from './booking-response.mapper.js';
import { targetHoursForDay } from './time-account-calculation.helper.js';

/** Far above what a week can hold; a guard against broken imports, not a page size. */
const MAX_BOOKINGS = 500;

@Injectable()
export class DashboardWeekService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PersonHelper) private readonly personHelper: PersonHelper,
    @Inject(AssignmentHelper) private readonly assignmentHelper: AssignmentHelper,
  ) {}

  async week(user: AuthenticatedIdentity, query: unknown = {}): Promise<WeekPlan> {
    const person = await this.personHelper.personForUser(user);
    const parsed = parseRequest(WeekQuerySchema, query);
    const now = new Date();
    const today = berlinDate(now);
    const { monday, weekNumber } = isoWeek(parsed.date ?? today);
    const dates = Array.from({ length: 7 }, (_, index) => addDays(monday, index));
    const weekStart = berlinMidnight(monday);
    const weekEnd = berlinMidnight(addDays(monday, 7));
    // Terms and absences are stored as calendar dates at UTC midnight.
    const firstDate = new Date(`${monday}T00:00:00.000Z`);
    const lastDate = new Date(`${addDays(monday, 6)}T00:00:00.000Z`);

    const assignment = await this.assignmentHelper.selectAssignment(
      person.id,
      parsed.assignmentId,
      undefined,
      parsed.assignmentId ? undefined : new Date(`${parsed.date ?? today}T00:00:00.000Z`),
    );
    const own = { personId: person.id, assignmentId: assignment.id };

    const [terms, bookings, running, absences, accounts, clockInType] =
      await this.prisma.$transaction(
        [
          this.prisma.employmentTerm.findMany({
            where: {
              assignmentId: assignment.id,
              AND: [
                { OR: [{ effectiveFrom: null }, { effectiveFrom: { lte: lastDate } }] },
                { OR: [{ effectiveTo: null }, { effectiveTo: { gt: firstDate } }] },
              ],
            },
            include: { holidayCalendar: true },
          }),
          this.prisma.booking.findMany({
            where: {
              ...own,
              startTime: { lt: weekEnd },
              OR: [
                { endTime: { gt: weekStart } },
                // A shift still running may have begun before Monday.
                {
                  endTime: null,
                  startTime: { gte: new Date(weekStart.getTime() - MAX_RUNNING_BOOKING_MS) },
                },
              ],
            },
            include: { timeType: true },
            orderBy: [{ startTime: 'asc' }, { id: 'asc' }],
            take: MAX_BOOKINGS,
          }),
          this.prisma.booking.findFirst({
            where: { ...own, endTime: null, startTime: { lte: now } },
            include: { timeType: true },
            orderBy: { startTime: 'desc' },
          }),
          this.prisma.absence.findMany({
            where: {
              ...own,
              status: { in: [AbsenceStatus.APPROVED, AbsenceStatus.REQUESTED] },
              startDate: { lte: lastDate },
              endDate: { gte: firstDate },
            },
            // APPROVED sorts before REQUESTED by name, so an approved absence wins a shared day.
            orderBy: [{ startDate: 'asc' }, { id: 'asc' }],
          }),
          this.prisma.timeAccount.aggregate({
            where: { ...own, periodEnd: { lt: new Date(`${today}T00:00:00.000Z`) } },
            _sum: { balance: true },
            _max: { periodEnd: true },
          }),
          this.prisma.timeType.findFirst({
            where: { code: 'WORK', isActive: true },
            select: { id: true },
          }),
        ],
        { isolationLevel: 'RepeatableRead' },
      );
    const waitingFor = await this.approverNames(
      absences
        .filter((absence) => absence.status === AbsenceStatus.REQUESTED)
        .map((absence) => absence.id),
    );
    const endable = (startTime: Date) =>
      now.getTime() - startTime.getTime() <= MAX_RUNNING_BOOKING_MS;

    const days = dates.map((date) => {
      const dayStart = berlinMidnight(date);
      const dayEnd = berlinMidnight(addDays(date, 1));
      const at = Date.parse(`${date}T00:00:00.000Z`);
      const employed =
        (assignment.employmentStartDate?.getTime() ?? -Infinity) <= at &&
        at <= (assignment.employmentEndDate?.getTime() ?? Infinity);
      const term = terms.find(
        (candidate) =>
          (candidate.effectiveFrom?.getTime() ?? -Infinity) <= at &&
          at < (candidate.effectiveTo?.getTime() ?? Infinity),
      );
      const covering = absences.filter(
        (absence) => absence.startDate.getTime() <= at && at <= absence.endDate.getTime(),
      );
      const approved = covering.filter((absence) => absence.status === AbsenceStatus.APPROVED);
      const absence = approved[0] ?? covering[0];
      const touching = bookings.filter(
        (booking) =>
          booking.startTime < dayEnd &&
          (booking.endTime
            ? booking.endTime > dayStart
            : booking.startTime >= dayStart || (endable(booking.startTime) && now > dayStart)),
      );
      const workedMilliseconds = touching.reduce((sum, booking) => {
        if (!isWorkingTimeCategory(booking.timeType.category)) return sum;
        // A forgotten booking has no known end and must not grow by the hour.
        const end = booking.endTime ?? (endable(booking.startTime) ? now : booking.startTime);
        const from = Math.max(booking.startTime.getTime(), dayStart.getTime());
        return sum + Math.max(0, Math.min(end.getTime(), dayEnd.getTime()) - from);
      }, 0);
      return {
        date,
        dayStart: dayStart.toISOString(),
        dayEnd: dayEnd.toISOString(),
        employed: employed && Boolean(term),
        holiday: term ? isKnownHoliday(term.holidayCalendar, date) : false,
        targetHours:
          employed && term
            ? targetHoursForDay(
                term,
                date,
                approved,
                touching.filter((booking) => isWorkingTimeCategory(booking.timeType.category)),
              )
            : 0,
        workedMilliseconds,
        bookings: touching.map(toBookingDto),
        absence: absence
          ? {
              id: absence.id,
              type: absence.type,
              status: absence.status,
              waitingFor: waitingFor.get(absence.id) ?? null,
            }
          : null,
      };
    });

    return {
      ...own,
      weekNumber,
      now: now.toISOString(),
      today,
      days,
      running: running ? { ...toBookingDto(running), endable: endable(running.startTime) } : null,
      clockInTimeTypeId: clockInType?.id ?? null,
      balance: accounts._max.periodEnd
        ? {
            hours: Number(Number(accounts._sum.balance ?? 0).toFixed(2)),
            through: accounts._max.periodEnd.toISOString().slice(0, 10),
          }
        : null,
    };
  }

  private async approverNames(absenceIds: string[]): Promise<Map<string, string>> {
    if (absenceIds.length === 0) return new Map();
    const workflows = await this.prisma.workflowInstance.findMany({
      where: {
        entityType: 'Absence',
        entityId: { in: absenceIds },
        status: { in: [WorkflowStatus.PENDING, WorkflowStatus.ESCALATED] },
        approverId: { not: null },
      },
      select: { entityId: true, approverId: true },
    });
    const approvers = await this.prisma.person.findMany({
      where: { id: { in: workflows.flatMap(({ approverId }) => approverId ?? []) } },
      select: { id: true, firstName: true, lastName: true },
    });
    const names = new Map(approvers.map((row) => [row.id, `${row.firstName} ${row.lastName}`]));
    return new Map(
      workflows.flatMap(({ entityId, approverId }) => {
        const name = approverId ? names.get(approverId) : undefined;
        return name ? [[entityId, name] as const] : [];
      }),
    );
  }
}
