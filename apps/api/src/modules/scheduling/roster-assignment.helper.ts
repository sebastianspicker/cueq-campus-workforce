/** Manages lock-aware roster shift assignment and removal. */
import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { AssignShiftSchema, RosterChangeQuerySchema } from '@cueq/contracts';
import {
  INBOX_NOTIFICATIONS_PORT,
  type InboxNotificationsPort,
} from '../../application/ports/inbox-notifications.port.js';
import { TimeThresholdPolicyHelper } from '../policy/public.js';
import { notifyRosterPeople } from './roster-notifications.js';
import { PrismaService } from '../../persistence/prisma.service.js';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import { AssignmentHelper, PersonHelper } from '../people/public.js';
import { AuditHelper } from '../audit/public.js';
import { ClosingLockHelper } from '../../platform/transactions/closing-lock.helper.js';
import { assertPersonAvailableForShift } from './roster-availability.helper.js';
import {
  assertRosterClosingGuardIsCurrent,
  assertRosterIsEditable,
  RosterShiftHelper,
} from './roster-shift.helper.js';
import {
  lockPersonWrites,
  lockRosterWrites,
} from '../../platform/transactions/transaction-lock.helper.js';
import { parseRequest } from '../../platform/http/validation/zod-validation.pipe.js';

/**
 * Manages shift assignments under roster and person advisory locks.
 * It rechecks mutable roster state inside the transaction before committing an assignment.
 */
@Injectable()
export class RosterAssignmentHelper {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PersonHelper) private readonly personHelper: PersonHelper,
    @Inject(AssignmentHelper) private readonly employmentAssignmentHelper: AssignmentHelper,
    @Inject(AuditHelper) private readonly auditHelper: AuditHelper,
    @Inject(ClosingLockHelper) private readonly closingLockHelper: ClosingLockHelper,
    @Inject(RosterShiftHelper) private readonly shiftHelper: RosterShiftHelper,
    @Inject(TimeThresholdPolicyHelper) private readonly thresholds: TimeThresholdPolicyHelper,
    @Inject(INBOX_NOTIFICATIONS_PORT) private readonly notifications: InboxNotificationsPort,
  ) {}

  async assignRosterShift(
    user: AuthenticatedIdentity,
    rosterId: string,
    shiftId: string,
    payload: unknown,
  ) {
    const actor = await this.personHelper.personForUser(user);
    const parsed = parseRequest(AssignShiftSchema, payload);

    const shift = await this.prisma.shift.findFirst({
      where: { id: shiftId, rosterId },
      include: {
        roster: {
          select: { organizationUnitId: true, status: true },
        },
      },
    });

    if (!shift) {
      throw new NotFoundException('Shift not found.');
    }

    this.shiftHelper.assertCanWriteRoster(
      user,
      actor.organizationUnitId,
      shift.roster.organizationUnitId,
    );
    assertRosterIsEditable(shift.roster.status, parsed.reason, shift.startTime);
    const closingAttempt = {
      actorId: actor.id,
      organizationUnitId: shift.roster.organizationUnitId,
      from: shift.startTime,
      to: shift.endTime,
      attemptedAction: 'SHIFT_ASSIGN',
      entityType: 'Shift',
      entityId: shift.id,
    };
    await this.closingLockHelper.assertClosingPeriodUnlockedForRange(closingAttempt);
    const resolved = await this.employmentAssignmentHelper.resolveInterval(
      parsed.personId,
      shift.startTime,
      shift.endTime,
      parsed.assignmentId,
      undefined,
      { termsAtStart: true },
    );
    if (resolved.organizationUnitId !== shift.roster.organizationUnitId) {
      throw new BadRequestException(
        'Selected appointment must belong to the roster organization unit.',
      );
    }

    const { assignment, person } = await this.prisma
      .$transaction(async (tx) => {
        await this.closingLockHelper.assertClosingPeriodUnlockedForRangeInTransaction(
          {
            organizationUnitId: shift.roster.organizationUnitId,
            from: shift.startTime,
            to: shift.endTime,
          },
          tx,
        );
        await lockRosterWrites(tx, [rosterId]);
        const currentShift = await tx.shift.findFirst({
          where: { id: shiftId, rosterId },
          include: {
            roster: { select: { organizationUnitId: true, status: true } },
          },
        });

        if (!currentShift) {
          throw new NotFoundException('Shift not found.');
        }

        assertRosterClosingGuardIsCurrent(closingAttempt, {
          organizationUnitId: currentShift.roster.organizationUnitId,
          from: currentShift.startTime,
          to: currentShift.endTime,
        });
        await lockPersonWrites(tx, [parsed.personId]);
        this.shiftHelper.assertCanWriteRoster(
          user,
          actor.organizationUnitId,
          currentShift.roster.organizationUnitId,
        );
        assertRosterIsEditable(currentShift.roster.status, parsed.reason, currentShift.startTime);

        const assignedPerson = await tx.person.findUnique({
          where: { id: parsed.personId },
          select: {
            id: true,
            firstName: true,
            lastName: true,
          },
        });

        if (!assignedPerson) {
          throw new NotFoundException('Person not found.');
        }
        const currentEmployment = await this.employmentAssignmentHelper.assertUnchanged(
          tx,
          resolved,
          currentShift.startTime,
          currentShift.endTime,
        );
        if (currentEmployment.organizationUnitId !== currentShift.roster.organizationUnitId) {
          throw new BadRequestException(
            'Selected appointment must belong to the roster organization unit.',
          );
        }

        await this.shiftHelper.ensureNoOverlappingAssignedShift(
          parsed.personId,
          currentShift.startTime,
          currentShift.endTime,
          currentShift.id,
          tx,
        );

        await assertPersonAvailableForShift(
          tx,
          { personId: parsed.personId, assignmentId: currentEmployment.assignment.id },
          currentShift,
          await this.thresholds.getThresholdsAt(currentShift.startTime, tx),
        );

        const exists = await tx.shiftAssignment.findFirst({
          where: { shiftId: currentShift.id, personId: parsed.personId },
          select: { id: true },
        });
        if (exists) {
          throw new BadRequestException('Person is already assigned to this shift.');
        }

        const created = await tx.shiftAssignment.create({
          data: {
            shiftId: currentShift.id,
            personId: parsed.personId,
            assignmentId: currentEmployment.assignment.id,
          },
        });

        await this.auditHelper.appendAudit(
          {
            actorId: actor.id,
            action: 'SHIFT_ASSIGNED',
            entityType: 'ShiftAssignment',
            entityId: created.id,
            after: {
              shiftId: created.shiftId,
              personId: created.personId,
              assignmentId: created.assignmentId,
            },
            reason: parsed.reason,
          },
          tx,
        );
        if (currentShift.roster.status === 'PUBLISHED') {
          await notifyRosterPeople(this.notifications, tx, rosterId, [created.personId]);
        }

        return { assignment: created, person: assignedPerson };
      })
      .catch((error: unknown) =>
        this.closingLockHelper.rethrowWithDurableClosingAudit(error, closingAttempt),
      );

    return {
      id: assignment.id,
      shiftId: assignment.shiftId,
      personId: assignment.personId,
      assignmentId: assignment.assignmentId,
      firstName: person.firstName,
      lastName: person.lastName,
      createdAt: assignment.createdAt.toISOString(),
      updatedAt: assignment.updatedAt.toISOString(),
    };
  }

  async unassignRosterShift(
    user: AuthenticatedIdentity,
    rosterId: string,
    shiftId: string,
    assignmentId: string,
    employmentAssignmentId?: string,
    query?: unknown,
  ) {
    const actor = await this.personHelper.personForUser(user);
    const { reason } = parseRequest(RosterChangeQuerySchema, query ?? {});
    const assignment = await this.prisma.shiftAssignment.findFirst({
      where: {
        id: assignmentId,
        shiftId,
        shift: { rosterId },
      },
      include: {
        shift: {
          select: {
            id: true,
            startTime: true,
            endTime: true,
            roster: {
              select: { organizationUnitId: true, status: true },
            },
          },
        },
      },
    });

    if (!assignment) {
      throw new NotFoundException('Shift assignment not found.');
    }
    if (employmentAssignmentId && employmentAssignmentId !== assignment.assignmentId) {
      throw new BadRequestException('Shift assignment appointment does not match the request.');
    }
    const resolved = await this.employmentAssignmentHelper.resolveInterval(
      assignment.personId,
      assignment.shift.startTime,
      assignment.shift.endTime,
      assignment.assignmentId,
      undefined,
      { termsAtStart: true },
    );

    this.shiftHelper.assertCanWriteRoster(
      user,
      actor.organizationUnitId,
      assignment.shift.roster.organizationUnitId,
    );
    assertRosterIsEditable(assignment.shift.roster.status, reason, assignment.shift.startTime);
    const closingAttempt = {
      actorId: actor.id,
      organizationUnitId: assignment.shift.roster.organizationUnitId,
      from: assignment.shift.startTime,
      to: assignment.shift.endTime,
      attemptedAction: 'SHIFT_UNASSIGN',
      entityType: 'ShiftAssignment',
      entityId: assignment.id,
    };
    await this.closingLockHelper.assertClosingPeriodUnlockedForRange(closingAttempt);

    await this.prisma
      .$transaction(async (tx) => {
        await this.closingLockHelper.assertClosingPeriodUnlockedForRangeInTransaction(
          {
            organizationUnitId: assignment.shift.roster.organizationUnitId,
            from: assignment.shift.startTime,
            to: assignment.shift.endTime,
          },
          tx,
        );
        await lockRosterWrites(tx, [rosterId]);
        const current = await tx.shiftAssignment.findFirst({
          where: { id: assignmentId, shiftId, shift: { rosterId } },
          include: {
            shift: {
              select: {
                id: true,
                startTime: true,
                endTime: true,
                assignments: { select: { personId: true } },
                roster: { select: { organizationUnitId: true, status: true } },
              },
            },
          },
        });

        if (!current) {
          throw new NotFoundException('Shift assignment not found.');
        }
        assertRosterClosingGuardIsCurrent(closingAttempt, {
          organizationUnitId: current.shift.roster.organizationUnitId,
          from: current.shift.startTime,
          to: current.shift.endTime,
        });
        this.shiftHelper.assertCanWriteRoster(
          user,
          actor.organizationUnitId,
          current.shift.roster.organizationUnitId,
        );
        assertRosterIsEditable(current.shift.roster.status, reason, current.shift.startTime);
        await lockPersonWrites(
          tx,
          current.shift.assignments.map((assignment) => assignment.personId),
        );
        const currentEmployment = await this.employmentAssignmentHelper.assertUnchanged(
          tx,
          resolved,
          current.shift.startTime,
          current.shift.endTime,
        );
        if (currentEmployment.assignment.id !== current.assignmentId) {
          throw new BadRequestException('Shift assignment appointment changed; retry removal.');
        }

        await tx.shiftAssignment.delete({ where: { id: current.id } });

        await this.auditHelper.appendAudit(
          {
            actorId: actor.id,
            action: 'SHIFT_UNASSIGNED',
            entityType: 'ShiftAssignment',
            entityId: current.id,
            before: { shiftId: current.shiftId, personId: current.personId },
            reason,
          },
          tx,
        );
        if (current.shift.roster.status === 'PUBLISHED') {
          await notifyRosterPeople(this.notifications, tx, rosterId, [current.personId]);
        }
      })
      .catch((error: unknown) =>
        this.closingLockHelper.rethrowWithDurableClosingAudit(error, closingAttempt),
      );

    return { deleted: true, assignmentId };
  }
}
