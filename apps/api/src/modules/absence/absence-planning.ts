/** What is already planned during an absence, for the people who have to replace the person. */
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Role, type Absence, type Prisma } from '@cueq/database';
import { absenceAppliesTo, isPersonWideAbsence } from '@cueq/domain';
import type { PlanningConflicts } from '@cueq/contracts';
import type { InboxNotificationsPort } from '../../application/ports/inbox-notifications.port.js';
import { decidableAfterEscalation } from '../../application/authorization/request-standing.js';
import { shiftsOfPeople } from '../../application/roster/person-shifts.js';
import { notifyUnitPlanners } from '../../application/roster/unit-planners.js';
import { addDays, berlinMidnight } from '../attendance/public.js';
import { HR_LIKE_ROLES } from '../people/public.js';
import { OPEN_WORKFLOW_STATUSES } from './absence-cancel.writer.js';
import { joined, unitDays } from './absence-calendar.query.js';
import { isoDay } from './absence-days.service.js';

type AbsenceRange = Pick<Absence, 'personId' | 'assignmentId' | 'type' | 'startDate' | 'endDate'>;

/** Absence dates are inclusive Berlin days. */
function instants({ startDate, endDate }: AbsenceRange) {
  return {
    from: berlinMidnight(isoDay(startDate)),
    to: berlinMidnight(addDays(isoDay(endDate), 1)),
  };
}

async function shiftsDuring(
  db: Pick<Prisma.TransactionClient, 'shiftAssignment'>,
  absence: AbsenceRange,
  range: { from: Date; to: Date; publishedOnly?: boolean },
) {
  const assigned = await shiftsOfPeople(db, { personIds: [absence.personId], ...range });
  return assigned
    .filter((entry) => absenceAppliesTo(absence, entry.assignmentId))
    .map((entry) => entry.shift);
}

/** Tells the planners which published rosters lost someone; the kind of absence stays unsaid. */
export async function warnPlannersAboutAbsence(
  notifications: InboxNotificationsPort,
  tx: Prisma.TransactionClient,
  absence: AbsenceRange,
): Promise<void> {
  const { from, to } = instants(absence);
  const now = new Date();
  if (to <= now) return;
  const shifts = await shiftsDuring(tx, absence, {
    from: from > now ? from : now,
    to,
    publishedOnly: true,
  });
  const rosters = new Map(shifts.map((shift) => [shift.rosterId, shift.roster.organizationUnitId]));
  for (const [id, organizationUnitId] of rosters) {
    await notifyUnitPlanners(
      notifications,
      tx,
      { id, organizationUnitId },
      'ROSTER_ABSENCE_CONFLICT',
    );
  }
}

/**
 * Whether the viewer's team calendar shows the unit of the absence on all its days: it covers only
 * the units of the viewer's chosen appointment, or of all of them, and administrators have none.
 */
async function calendarCovers(
  db: Pick<Prisma.TransactionClient, 'employmentAssignment'>,
  actor: { id: string; role: Role; assignmentId?: string },
  absence: AbsenceRange,
): Promise<boolean> {
  if (actor.role === Role.ADMIN) return false;
  const [theirs, own] = await Promise.all([
    db.employmentAssignment.findMany({
      where: { id: absence.assignmentId },
      include: { terms: true },
    }),
    db.employmentAssignment.findMany({
      where: { personId: actor.id, id: actor.assignmentId },
      include: { terms: true },
    }),
  ]);
  const [from, to] = [isoDay(absence.startDate), isoDay(absence.endDate)];
  const viewer = own.flatMap(unitDays);
  const needed = theirs.flatMap(unitDays).filter((days) => days.from <= to && days.to >= from);
  return (
    needed.length > 0 &&
    needed.every((days) =>
      joined(viewer.filter((seen) => seen.unitId === days.unitId)).some(
        (seen) =>
          seen.from <= (days.from > from ? days.from : from) &&
          seen.to >= (days.to < to ? days.to : to),
      ),
    )
  );
}

/** For the owner, HR and whoever may decide the open request, also after it has escalated. */
export async function absencePlanningConflicts(
  db: Prisma.TransactionClient,
  actor: { id: string; role: Role; assignmentId?: string },
  absenceId: string,
): Promise<PlanningConflicts> {
  const absence = await db.absence.findUnique({ where: { id: absenceId } });
  if (!absence) throw new NotFoundException('Absence not found.');
  if (!HR_LIKE_ROLES.has(actor.role) && absence.personId !== actor.id) {
    const decides = await db.workflowInstance.findFirst({
      where: {
        entityType: 'Absence',
        entityId: absenceId,
        approverId: actor.id,
        status: { in: OPEN_WORKFLOW_STATUSES },
      },
      select: { id: true },
    });
    const request = { entityType: 'Absence', entityId: absenceId };
    if (!decides && !(await decidableAfterEscalation(db, actor, request)).size) {
      throw new ForbiddenException(
        'Only HR and the approver may see what this person is planned for.',
      );
    }
  }

  const range = instants(absence);
  const [person, shifts, rotations] = await Promise.all([
    db.person.findUniqueOrThrow({
      where: { id: absence.personId },
      select: { firstName: true, lastName: true },
    }),
    shiftsDuring(db, absence, range),
    db.onCallRotation.findMany({
      where: {
        personId: absence.personId,
        assignmentId: isPersonWideAbsence(absence.type) ? undefined : absence.assignmentId,
        startTime: { lt: range.to },
        endTime: { gt: range.from },
      },
      include: { organizationUnit: { select: { name: true } } },
      orderBy: [{ startTime: 'asc' }, { id: 'asc' }],
    }),
  ]);
  return {
    personId: absence.personId,
    ...person,
    unitCalendarVisible: await calendarCovers(db, actor, absence),
    shifts: shifts.map((shift) => ({
      shiftId: shift.id,
      rosterId: shift.rosterId,
      shiftType: shift.shiftType,
      organizationUnitId: shift.roster.organizationUnitId,
      organizationUnitName: shift.roster.organizationUnit.name,
      startTime: shift.startTime.toISOString(),
      endTime: shift.endTime.toISOString(),
    })),
    onCallRotations: rotations.map((rotation) => ({
      rotationId: rotation.id,
      organizationUnitId: rotation.organizationUnitId,
      organizationUnitName: rotation.organizationUnit.name,
      startTime: rotation.startTime.toISOString(),
      endTime: rotation.endTime.toISOString(),
    })),
  };
}
