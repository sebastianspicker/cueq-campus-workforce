/** Queries eligible bookings and evaluates roster plan-versus-actual coverage. */
import type { TimeTypeCategory } from '@cueq/database';
import { evaluatePlanVsActualCoverage, WORKING_TIME_CATEGORIES } from '@cueq/domain';
import type { PrismaService } from '../../persistence/prisma.service.js';
import { appointmentCoversOrganizationUnit } from './appointment-eligibility.js';

export type RosterWithPlanShifts = {
  id: string;
  organizationUnitId: string;
  periodStart: Date;
  periodEnd: Date;
  shifts: Array<{
    id: string;
    startTime: Date;
    endTime: Date;
    shiftType: string;
    minStaffing: number;
    assignments: Array<{ personId: string }>;
  }>;
};

export type PlanVsActualBooking = {
  personId: string;
  startTime: Date;
  endTime: Date | null;
  timeType: { category: TimeTypeCategory };
};

/** The time a roster's shifts take: the last night of a period ends after the period. */
export function rosterWindow(roster: {
  periodStart: Date;
  periodEnd: Date;
  shifts: Array<{ startTime: Date; endTime: Date }>;
}) {
  return {
    from: roster.periodStart,
    to: roster.shifts.reduce(
      (latest, shift) => (shift.endTime > latest ? shift.endTime : latest),
      roster.periodEnd,
    ),
  };
}

/** Query eligible work bookings through the supplied client and evaluate roster coverage. */
export async function buildRosterPlanVsActual(
  db: Pick<PrismaService, 'booking'>,
  roster: RosterWithPlanShifts,
) {
  const window = rosterWindow(roster);
  const bookings = await db.booking.findMany({
    where: {
      assignment: {
        terms: {
          some: {
            organizationUnitId: roster.organizationUnitId,
            AND: [
              { OR: [{ effectiveFrom: null }, { effectiveFrom: { lt: window.to } }] },
              { OR: [{ effectiveTo: null }, { effectiveTo: { gt: window.from } }] },
            ],
          },
        },
      },
      timeType: {
        category: { in: [...WORKING_TIME_CATEGORIES] },
      },
      startTime: { lt: window.to },
      OR: [{ endTime: { gt: window.from } }, { endTime: null, startTime: { gte: window.from } }],
    },
    select: {
      personId: true,
      startTime: true,
      endTime: true,
      timeType: { select: { category: true } },
      assignment: {
        select: {
          employmentStartDate: true,
          employmentEndDate: true,
          terms: {
            where: {
              AND: [
                { OR: [{ effectiveFrom: null }, { effectiveFrom: { lt: window.to } }] },
                { OR: [{ effectiveTo: null }, { effectiveTo: { gt: window.from } }] },
              ],
            },
            orderBy: [{ effectiveFrom: { sort: 'asc', nulls: 'first' } }, { id: 'asc' }],
            take: 101,
            select: {
              id: true,
              effectiveFrom: true,
              effectiveTo: true,
              organizationUnitId: true,
            },
          },
        },
      },
    },
  });

  const eligibleBookings = bookings.filter((booking) => {
    if (booking.assignment.terms.length > 100) {
      throw new RangeError('Booking appointment spans more than 100 term versions.');
    }
    return appointmentCoversOrganizationUnit(
      booking.assignment,
      roster.organizationUnitId,
      booking.startTime,
    );
  });
  return buildRosterPlanVsActualFromBookings(roster, eligibleBookings);
}

/** Evaluate roster coverage from a caller-provided eligible booking projection. */
export function buildRosterPlanVsActualFromBookings(
  roster: RosterWithPlanShifts,
  bookings: readonly PlanVsActualBooking[],
) {
  return evaluatePlanVsActualCoverage(
    roster.shifts.map((shift) => ({
      shiftId: shift.id,
      startTime: shift.startTime.toISOString(),
      endTime: shift.endTime.toISOString(),
      shiftType: shift.shiftType,
      minStaffing: shift.minStaffing,
      assignedPersonIds: shift.assignments.map((assignment) => assignment.personId),
    })),
    bookings.map((booking) => ({
      personId: booking.personId,
      startTime: booking.startTime.toISOString(),
      endTime: (booking.endTime ?? booking.startTime).toISOString(),
      timeTypeCategory: booking.timeType.category,
    })),
  );
}
