/** Fills in what a request leaves open about the appointments and the period it concerns. */
import { ConflictException, HttpException } from '@nestjs/common';
import type { Prisma } from '@cueq/database';
import type { AssignmentHelper } from '../people/public.js';

const DAY_MS = 86_400_000;

/**
 * The colleague's appointment in the unit of the roster, for a swap that names none. Without one
 * there the usual resolution applies and says what is wrong.
 */
export async function appointmentInUnit(
  assignmentHelper: Pick<AssignmentHelper, 'resolveIntervals'>,
  tx: Prisma.TransactionClient,
  input: { personId: string; organizationUnitId: string; from: Date; to: Date },
): Promise<string | undefined> {
  const { personId, organizationUnitId, from, to } = input;
  const appointments = await tx.employmentAssignment.findMany({
    where: { personId },
    select: { id: true },
  });
  const resolved = await assignmentHelper.resolveIntervals(
    appointments.map(({ id }) => ({ personId, from, to, assignmentId: id, termsAtStart: true })),
    tx,
  );
  const inUnit = resolved.flatMap((employment) =>
    employment instanceof HttpException || employment.organizationUnitId !== organizationUnitId
      ? []
      : [employment.assignment.id],
  );
  if (inUnit.length > 1) {
    throw new ConflictException({
      code: 'ASSIGNMENT_REQUIRED',
      message: 'Select an appointment for this request.',
    });
  }
  return inUnit[0];
}

/** The one appointment that runs at some time in the period, if it is not named. */
async function appointmentIn(
  assignmentHelper: Pick<AssignmentHelper, 'selectAssignment'>,
  tx: Prisma.TransactionClient,
  input: { personId: string; assignmentId?: string; start: Date; end: Date },
) {
  const { personId, assignmentId, start, end } = input;
  if (assignmentId) return assignmentHelper.selectAssignment(personId, assignmentId, tx);
  const firstDay = new Date(start.toISOString().slice(0, 10));
  const [appointment, second] = await tx.employmentAssignment.findMany({
    where: {
      personId,
      AND: [
        { OR: [{ employmentStartDate: null }, { employmentStartDate: { lte: end } }] },
        { OR: [{ employmentEndDate: null }, { employmentEndDate: { gte: firstDay } }] },
      ],
    },
    take: 2,
  });
  // None or several: the resolution over the whole period names the problem.
  return second || !appointment
    ? assignmentHelper.selectAssignment(personId, undefined, tx, start, end)
    : appointment;
}

/**
 * The requested period cut to the appointment, with the terms in force on its last day: a month in
 * which the appointment starts, ends or changes can then still be requested.
 */
export async function overtimePeriod(
  assignmentHelper: Pick<AssignmentHelper, 'selectAssignment' | 'resolveInterval'>,
  tx: Prisma.TransactionClient,
  input: { personId: string; assignmentId?: string; start: Date; end: Date },
) {
  const appointment = await appointmentIn(assignmentHelper, tx, input);
  const { employmentStartDate, employmentEndDate } = appointment;
  const start =
    employmentStartDate && employmentStartDate > input.start ? employmentStartDate : input.start;
  // The end date is the last day of the appointment and counts up to its last second.
  const last = employmentEndDate ? employmentEndDate.getTime() + DAY_MS - 1000 : Infinity;
  const end = new Date(Math.min(input.end.getTime(), last));
  // Nothing of the period lies in the appointment: resolving it as asked says so.
  const resolved =
    start < end
      ? await assignmentHelper.resolveInterval(
          input.personId,
          new Date(end.getTime() - 1),
          undefined,
          appointment.id,
          tx,
        )
      : await assignmentHelper.resolveInterval(
          input.personId,
          input.start,
          input.end,
          appointment.id,
          tx,
        );
  return { start, end, resolved };
}
