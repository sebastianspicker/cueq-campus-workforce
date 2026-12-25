/** Checks every assignment of a roster at once, with a fixed number of queries. */
import { HttpException } from '@nestjs/common';
import { AbsenceStatus, type Prisma } from '@cueq/database';
import { shiftsOfPeople } from '../../application/roster/person-shifts.js';
import type { AssignmentHelper } from '../people/public.js';
import type { TimeThresholdPolicyHelper } from '../policy/public.js';
import { bookedWork } from './call-out-rest.js';
import { availabilityProblem, availabilityWindow } from './roster-availability.helper.js';

type RosterToCheck = {
  organizationUnitId: string;
  shifts: Array<{
    id: string;
    startTime: Date;
    endTime: Date;
    shiftType: string;
    assignments: Array<{
      id: string;
      personId: string;
      assignmentId: string;
      person: { firstName: string; lastName: string };
    }>;
  }>;
};

function groupByPerson<T extends { personId: string }>(rows: T[]) {
  const groups = new Map<string, T[]>();
  for (const row of rows) groups.set(row.personId, [...(groups.get(row.personId) ?? []), row]);
  return groups;
}

function employmentProblem(error: HttpException) {
  const code: unknown = Reflect.get(Object(error.getResponse()), 'code');
  return {
    code: typeof code === 'string' ? code : 'ASSIGNMENT_NOT_EFFECTIVE',
    message: error.message,
  };
}

/** One entry per assignment that stands in the way of publication. */
export async function rosterConflicts(
  dependencies: {
    assignmentHelper: Pick<AssignmentHelper, 'resolveIntervals'>;
    thresholds: Pick<TimeThresholdPolicyHelper, 'thresholdsByInstant'>;
  },
  tx: Prisma.TransactionClient,
  roster: RosterToCheck,
) {
  const entries = roster.shifts.flatMap((shift) =>
    shift.assignments.map((assignment) => ({ shift, assignment })),
  );
  if (entries.length === 0) return [];

  const personIds = [...new Set(entries.map(({ assignment }) => assignment.personId))];
  const window = availabilityWindow(
    new Date(Math.min(...entries.map(({ shift }) => shift.startTime.getTime()))),
    new Date(Math.max(...entries.map(({ shift }) => shift.endTime.getTime()))),
  );
  const employments = await dependencies.assignmentHelper.resolveIntervals(
    entries.map(({ shift, assignment }) => ({
      personId: assignment.personId,
      from: shift.startTime,
      to: shift.endTime,
      assignmentId: assignment.assignmentId,
      termsAtStart: true,
    })),
    tx,
  );
  const absences = groupByPerson(
    await tx.absence.findMany({
      where: {
        personId: { in: personIds },
        status: AbsenceStatus.APPROVED,
        ...window.absences,
      },
      select: {
        id: true,
        personId: true,
        assignmentId: true,
        type: true,
        startDate: true,
        endDate: true,
      },
    }),
  );
  const assigned = groupByPerson(await shiftsOfPeople(tx, { personIds, ...window.shifts }));
  const deployments = groupByPerson(
    await tx.onCallDeployment.findMany({
      where: {
        personId: { in: personIds },
        startTime: { lt: window.shifts.to },
        endTime: { gt: window.shifts.from },
      },
      select: { personId: true, startTime: true, endTime: true },
    }),
  );
  const bookings = groupByPerson(await bookedWork(tx, { personIds, ...window.shifts }));
  const thresholdsAt = await dependencies.thresholds.thresholdsByInstant(tx);

  return entries.flatMap(({ shift, assignment }, index) => {
    const employment = employments[index];
    const others = (assigned.get(assignment.personId) ?? [])
      .map((entry) => entry.shift)
      .filter((other) => other.id !== shift.id);
    const problem =
      employment instanceof HttpException
        ? employmentProblem(employment)
        : employment?.organizationUnitId !== roster.organizationUnitId
          ? {
              code: 'APPOINTMENT_OUTSIDE_UNIT',
              message: 'The appointment does not belong to the roster unit at this time.',
            }
          : others.some(
                (other) => other.startTime < shift.endTime && other.endTime > shift.startTime,
              )
            ? { code: 'SHIFT_OVERLAP', message: 'Person has an overlapping assigned shift.' }
            : availabilityProblem(shift, {
                assignmentId: assignment.assignmentId,
                absences: absences.get(assignment.personId) ?? [],
                others,
                deployments: deployments.get(assignment.personId) ?? [],
                bookings: bookings.get(assignment.personId) ?? [],
                thresholds: thresholdsAt(shift.startTime),
              });
    if (!problem) return [];
    return [
      {
        // kind, id, from and to are the shape every client reads for records in the way.
        kind: problem.code,
        id: assignment.id,
        from: shift.startTime.toISOString(),
        to: shift.endTime.toISOString(),
        shiftId: shift.id,
        shiftType: shift.shiftType,
        personId: assignment.personId,
        firstName: assignment.person.firstName,
        lastName: assignment.person.lastName,
        message: problem.message,
      },
    ];
  });
}
