/** Records that a contract change must not reinterpret, and planning HR has to check afterwards. */
import { ConflictException } from '@nestjs/common';
import { AbsenceStatus, type Prisma } from '@cueq/database';
import type { EmploymentRecord, EmploymentReviewItem } from '@cueq/contracts';

const REPORTED_PER_KIND = 50;

function record(kind: EmploymentRecord['kind'], id: string, from: Date, to: Date | null) {
  return { kind, id, from: from.toISOString(), to: to?.toISOString() ?? null };
}

/**
 * A new term may only be crossed by nothing: records after its start resolve to it.
 * After the last day of an appointment there may be no records at all.
 */
export async function assertNoConflictingRecords(
  tx: Prisma.TransactionClient,
  assignmentId: string,
  boundary: Date,
  change: 'TERM' | 'END_DATE',
) {
  const start = change === 'TERM' ? { lt: boundary } : undefined;
  const take = REPORTED_PER_KIND;
  const [bookings, absences, accounts, shifts, rotations] = await Promise.all([
    tx.booking.findMany({
      where: {
        assignmentId,
        // Someone who is clocked in now has not worked beyond the boundary yet.
        OR: [{ endTime: { gt: boundary } }, { endTime: null, startTime: { gte: boundary } }],
      },
      select: { id: true, startTime: true, endTime: true },
      take,
    }),
    tx.absence.findMany({
      where: {
        assignmentId,
        status: { in: [AbsenceStatus.REQUESTED, AbsenceStatus.APPROVED] },
        startDate: start,
        endDate: { gte: boundary },
      },
      select: { id: true, startDate: true, endDate: true },
      take,
    }),
    tx.timeAccount.findMany({
      where: {
        assignmentId,
        periodEnd: { gt: boundary },
        // An empty remainder is what splitting an account at the last day leaves behind.
        OR: [
          { periodStart: { lt: boundary } },
          ...(change === 'END_DATE'
            ? [
                { targetHours: { not: 0 } },
                { actualHours: { not: 0 } },
                { overtimeHours: { not: 0 } },
              ]
            : []),
        ],
      },
      select: { id: true, periodStart: true, periodEnd: true },
      take,
    }),
    tx.shiftAssignment.findMany({
      where: { assignmentId, shift: { startTime: start, endTime: { gt: boundary } } },
      select: { id: true, shift: { select: { startTime: true, endTime: true } } },
      take,
    }),
    tx.onCallRotation.findMany({
      where: { assignmentId, startTime: start, endTime: { gt: boundary } },
      select: { id: true, startTime: true, endTime: true },
      take,
    }),
  ]);
  const conflicts: EmploymentRecord[] = [
    ...bookings.map((row) => record('BOOKING', row.id, row.startTime, row.endTime)),
    ...absences.map((row) => record('ABSENCE', row.id, row.startDate, row.endDate)),
    ...accounts.map((row) => record('TIME_ACCOUNT', row.id, row.periodStart, row.periodEnd)),
    ...shifts.map((row) => record('SHIFT', row.id, row.shift.startTime, row.shift.endTime)),
    ...rotations.map((row) => record('ON_CALL_ROTATION', row.id, row.startTime, row.endTime)),
  ];
  if (!conflicts.length) return;
  const day = boundary.toISOString().slice(0, 10);
  throw new ConflictException({
    code: change === 'TERM' ? 'TERM_CONFLICTS' : 'END_DATE_CONFLICTS',
    message:
      change === 'TERM'
        ? `Some records cross ${day}, the start of the new term. Split or shorten them so that they end before that day, or choose another day.`
        : `Some records lie after the last day of the appointment. Cancel or move everything from ${day} on, or choose a later end date.`,
    conflicts,
  });
}

/** Later shifts and rotations keep the unit they were planned in; HR decides what happens to them. */
export async function planningInOtherUnits(
  tx: Prisma.TransactionClient,
  assignmentId: string,
  from: Date,
  organizationUnitId: string,
): Promise<EmploymentReviewItem[]> {
  const [shifts, rotations] = await Promise.all([
    tx.shiftAssignment.findMany({
      where: {
        assignmentId,
        shift: {
          startTime: { gte: from },
          roster: { organizationUnitId: { not: organizationUnitId } },
        },
      },
      select: { id: true, shift: { select: { startTime: true, endTime: true } } },
      orderBy: { shift: { startTime: 'asc' } },
    }),
    tx.onCallRotation.findMany({
      where: {
        assignmentId,
        startTime: { gte: from },
        organizationUnitId: { not: organizationUnitId },
      },
      select: { id: true, startTime: true, endTime: true },
      orderBy: { startTime: 'asc' },
    }),
  ]);
  return [
    ...shifts.map((row) => record('SHIFT', row.id, row.shift.startTime, row.shift.endTime)),
    ...rotations.map((row) => record('ON_CALL_ROTATION', row.id, row.startTime, row.endTime)),
  ].map((item) => ({
    ...item,
    reason: 'OTHER_UNIT' as const,
    previousDays: null,
    days: null,
  }));
}
