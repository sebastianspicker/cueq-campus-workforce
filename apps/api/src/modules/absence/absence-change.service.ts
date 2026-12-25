/** Cancels and shortens absences: directly, on request, or as a correction after the closing. */
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  type Absence,
  AbsenceStatus,
  type AbsenceType,
  type Prisma,
  WorkflowStatus,
  WorkflowType,
} from '@cueq/database';
import { countAssignmentWorkingDays } from '@cueq/domain';
import { RemoveAbsenceDaysSchema, type Absence as AbsenceResponse } from '@cueq/contracts';
import { PrismaService } from '../../persistence/prisma.service.js';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import type {
  AbsenceCorrectionInput,
  AbsenceCorrectionPort,
} from '../../application/ports/absence-correction.port.js';
import {
  WORKFLOW_RUNTIME_PORT,
  type WorkflowRuntimePort,
} from '../../application/ports/workflow-runtime.port.js';
import { AuditHelper } from '../audit/public.js';
import {
  PersonHelper,
  AssignmentHelper,
  HR_LIKE_ROLES,
  assertCanActForPerson,
  requiredHolidays,
} from '../people/public.js';
import {
  ClosingLockHelper,
  type ClosingBlockedAttemptInput,
} from '../../platform/transactions/closing-lock.helper.js';
import { lockPersonWrites } from '../../platform/transactions/transaction-lock.helper.js';
import { parseRequest } from '../../platform/http/validation/zod-validation.pipe.js';
import { berlinDate } from './absence-calendar.query.js';
import {
  clipToAbsence,
  isChangeRequest,
  mayStillBeWithdrawn,
  removeAbsenceDays,
} from './absence-cancel.writer.js';
import { approverFor, writeAbsenceCreation } from './absence-create.writer.js';
import { countAppointmentDays, isoDay, termSegments } from './absence-days.service.js';
import { canSeeAbsenceNote, toAbsenceResponse } from './absence-response.mapper.js';
import {
  INBOX_NOTIFICATIONS_PORT,
  requestWaiting,
  type InboxNotificationsPort,
} from '../../application/ports/inbox-notifications.port.js';

type Cut = { from?: Date; to?: Date; reason?: string };

function assertChangeable(absence: Absence) {
  if (absence.status !== AbsenceStatus.REQUESTED && absence.status !== AbsenceStatus.APPROVED) {
    throw new BadRequestException('Only requested or approved absences can be cancelled.');
  }
}

function cutOf(absence: Absence, from?: Date, to?: Date) {
  const cut = clipToAbsence(absence, from, to);
  if (!cut) throw new BadRequestException('Choose days that belong to this absence.');
  return cut;
}

const absenceChanged = () =>
  new ConflictException({
    code: 'ABSENCE_CHANGED',
    message: 'This absence changed in the meantime. Reload it and try again.',
    retryable: true,
  });

@Injectable()
export class AbsenceChangeService implements AbsenceCorrectionPort {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PersonHelper) private readonly personHelper: PersonHelper,
    @Inject(AssignmentHelper) private readonly assignmentHelper: AssignmentHelper,
    @Inject(AuditHelper) private readonly auditHelper: AuditHelper,
    @Inject(ClosingLockHelper) private readonly closingLockHelper: ClosingLockHelper,
    @Inject(WORKFLOW_RUNTIME_PORT) private readonly workflowRuntimeService: WorkflowRuntimePort,
    @Inject(INBOX_NOTIFICATIONS_PORT) private readonly notifications: InboxNotificationsPort,
  ) {}

  cancel(user: AuthenticatedIdentity, absenceId: string): Promise<AbsenceResponse> {
    return this.change(user, absenceId, {}, 'ABSENCE_CANCEL');
  }

  removeDays(
    user: AuthenticatedIdentity,
    absenceId: string,
    payload: unknown,
  ): Promise<AbsenceResponse> {
    const parsed = parseRequest(RemoveAbsenceDaysSchema, payload);
    return this.change(
      user,
      absenceId,
      {
        from: new Date(parsed.from),
        to: parsed.to ? new Date(parsed.to) : undefined,
        reason: parsed.reason,
      },
      'ABSENCE_REMOVE_DAYS',
    );
  }

  /**
   * HR changes other people's absences at once, and a pending request is its owner's to reduce.
   * Granted leave binds both sides: its owner asks, and the approver decides.
   */
  private async change(
    user: AuthenticatedIdentity,
    absenceId: string,
    input: Cut,
    attemptedAction: string,
  ): Promise<AbsenceResponse> {
    const actor = await this.personHelper.personForUser(user);
    const absence = await this.prisma.absence.findUnique({ where: { id: absenceId } });
    if (!absence) throw new NotFoundException('Absence not found.');
    assertCanActForPerson(user, actor.id, absence.personId);
    assertChangeable(absence);
    const cut = cutOf(absence, input.from, input.to);
    const byHr = HR_LIKE_ROLES.has(user.role) && actor.id !== absence.personId;
    const direct = byHr || absence.status === AbsenceStatus.REQUESTED;
    if (!direct && !mayStillBeWithdrawn(absence, cut.from, berlinDate())) {
      throw new ForbiddenException({
        code: 'ABSENCE_ALREADY_STARTED',
        message: 'These days have already begun. Ask HR to change the absence.',
      });
    }

    let attempt: ClosingBlockedAttemptInput | undefined;
    const result = await this.prisma
      .$transaction(async (tx) => {
        const segments = await termSegments(tx, absence.assignmentId, cut.from, cut.to);
        const [firstSegment] = segments;
        if (!firstSegment)
          throw new BadRequestException('Choose days that belong to this absence.');
        const ranges = segments.map(({ organizationUnitId, from, to }) => ({
          actorId: actor.id,
          organizationUnitId,
          from,
          to,
          attemptedAction,
          entityType: 'Absence',
          entityId: absence.id,
        }));
        attempt = ranges[0];
        // A request still open counts nowhere, so it can be withdrawn whatever the month.
        if (absence.status !== AbsenceStatus.REQUESTED) {
          await this.closingLockHelper.assertClosingPeriodsUnlockedForRangesInTransaction(
            ranges,
            tx,
          );
        }
        // Routed before the person lock, in the same lock order as a new request.
        const routing = direct
          ? null
          : await this.routeChangeRequest(tx, absence, firstSegment.term);
        await lockPersonWrites(tx, [absence.personId]);
        const current = await this.reread(tx, absence);
        if (!routing) {
          const verb = input.from ? 'changed' : 'cancelled';
          const who = actor.id === absence.personId ? 'the employee' : 'HR';
          const row = await removeAbsenceDays(tx, {
            actorId: actor.id,
            absence: current,
            ...cut,
            note: `absence ${verb} by ${who}`,
            // An employee's words are private; HR's reason belongs to the record.
            reason: byHr ? input.reason : undefined,
            auditHelper: this.auditHelper,
          });
          return { row, changeRequestId: undefined };
        }
        const changeRequestId = await this.requestChange(
          tx,
          actor.id,
          current,
          cut,
          routing,
          input,
        );
        return { row: current, changeRequestId };
      })
      .catch((error: unknown) => {
        if (!attempt) throw error;
        return this.closingLockHelper.rethrowWithDurableClosingAudit(error, attempt);
      });

    return {
      ...toAbsenceResponse(result.row, canSeeAbsenceNote(user, actor.id, result.row)),
      changeRequestId: result.changeRequestId,
    };
  }

  private routeChangeRequest(
    tx: Prisma.TransactionClient,
    absence: Absence,
    term: { organizationUnitId: string; supervisorId: string | null },
  ) {
    return this.workflowRuntimeService.buildWorkflowAssignment(
      {
        type: WorkflowType.LEAVE_REQUEST,
        requesterId: absence.personId,
        requesterOrganizationUnitId: term.organizationUnitId,
        ...approverFor(absence.type, term.supervisorId),
      },
      tx,
    );
  }

  private async reread(tx: Prisma.TransactionClient, expected: Absence): Promise<Absence> {
    const current = await tx.absence.findUnique({ where: { id: expected.id } });
    if (!current) throw new NotFoundException('Absence not found.');
    assertChangeable(current);
    if (
      current.status !== expected.status ||
      current.startDate.getTime() !== expected.startDate.getTime() ||
      current.endDate.getTime() !== expected.endDate.getTime()
    ) {
      throw absenceChanged();
    }
    return current;
  }

  private async requestChange(
    tx: Prisma.TransactionClient,
    actorId: string,
    absence: Absence,
    cut: { from: Date; to: Date },
    routing: Awaited<ReturnType<WorkflowRuntimePort['buildWorkflowAssignment']>>,
    input: Cut,
  ): Promise<string> {
    const pending = await tx.workflowInstance.findMany({
      where: {
        type: WorkflowType.LEAVE_REQUEST,
        entityType: 'Absence',
        entityId: absence.id,
        status: { in: [WorkflowStatus.PENDING, WorkflowStatus.ESCALATED] },
      },
      select: { requestPayload: true },
    });
    if (pending.some(isChangeRequest)) {
      throw new ConflictException({
        code: 'ABSENCE_CHANGE_PENDING',
        message: 'A change of this absence is already waiting for a decision.',
      });
    }
    const removed = { removeFrom: isoDay(cut.from), removeTo: isoDay(cut.to) };
    const removeDays = await countAppointmentDays(tx, absence.assignmentId, cut.from, cut.to);
    const workflow = await tx.workflowInstance.create({
      data: {
        type: WorkflowType.LEAVE_REQUEST,
        status: routing.status,
        requesterId: absence.personId,
        subjectPersonId: absence.personId,
        assignmentId: absence.assignmentId,
        approverId: routing.approverId,
        entityType: 'Absence',
        entityId: absence.id,
        // Says what is asked, also where a screen does not read the flag in the payload.
        reason: [
          `Take back ${removed.removeFrom} to ${removed.removeTo} of an approved absence`,
          input.reason,
        ]
          .filter(Boolean)
          .join(': '),
        requestPayload: {
          cancellation: true,
          ...removed,
          removeDays,
          assignmentId: absence.assignmentId,
          type: absence.type,
          startDate: isoDay(absence.startDate),
          endDate: isoDay(absence.endDate),
        },
        submittedAt: routing.submittedAt,
        dueAt: routing.dueAt,
        escalationLevel: routing.escalationLevel,
        delegationTrail: routing.delegationTrail,
      },
    });
    await this.auditHelper.appendAudit(
      {
        actorId,
        action: 'ABSENCE_CANCELLATION_REQUESTED',
        entityType: 'Absence',
        entityId: absence.id,
        after: { workflowId: workflow.id, approverId: workflow.approverId, ...removed },
      },
      tx,
    );
    await this.notifications.append(tx, requestWaiting(workflow));
    return workflow.id;
  }

  /** The caller has an approved correction and decides through `checkDays` what may change. */
  async correct(tx: Prisma.TransactionClient, input: AbsenceCorrectionInput) {
    const { change } = input;
    return change.action === 'RECORD'
      ? this.correctByRecording(tx, input, change)
      : this.correctByRemoving(tx, input, change);
  }

  private async correctByRecording(
    tx: Prisma.TransactionClient,
    input: AbsenceCorrectionInput,
    change: Extract<AbsenceCorrectionInput['change'], { action: 'RECORD' }>,
  ) {
    const start = new Date(change.startDate);
    const end = new Date(change.endDate);
    const endExclusive = new Date(end.getTime() + 86_400_000);
    const resolved = await this.assignmentHelper.resolveInterval(
      input.personId,
      start,
      endExclusive,
      change.assignmentId,
      tx,
    );
    const daySpan = countAssignmentWorkingDays({
      startDate: change.startDate,
      endDate: change.endDate,
      workingDays: resolved.term.workingDays,
      holidayDates: requiredHolidays(
        resolved.term.holidayCalendar,
        change.startDate,
        change.endDate,
      ),
    });
    await input.checkDays([
      { organizationUnitId: resolved.organizationUnitId, from: start, to: end },
    ]);
    const absence = await writeAbsenceCreation(tx, {
      notifications: this.notifications,
      actorId: input.actorId,
      parsed: { ...change, type: change.type as AbsenceType, personId: input.personId },
      resolved,
      start,
      end,
      endExclusive,
      daySpan,
      // The second person of the correction approved it already.
      status: AbsenceStatus.APPROVED,
      requiresApproval: false,
      assignmentHelper: this.assignmentHelper,
      assertClosingUnlocked: async () => {},
      workflowRuntimeService: this.workflowRuntimeService,
      auditHelper: this.auditHelper,
    });
    return { absence, assignmentId: absence.assignmentId, from: start, to: end };
  }

  private async correctByRemoving(
    tx: Prisma.TransactionClient,
    input: AbsenceCorrectionInput,
    change: Extract<AbsenceCorrectionInput['change'], { action: 'REMOVE_DAYS' }>,
  ) {
    const absence = await tx.absence.findUnique({ where: { id: change.absenceId } });
    if (!absence || absence.personId !== input.personId) {
      throw new NotFoundException('Absence not found.');
    }
    assertChangeable(absence);
    const cut = cutOf(absence, new Date(change.from), change.to ? new Date(change.to) : undefined);
    await input.checkDays(await termSegments(tx, absence.assignmentId, cut.from, cut.to));
    await lockPersonWrites(tx, [absence.personId]);
    const row = await removeAbsenceDays(tx, {
      actorId: input.actorId,
      absence: await this.reread(tx, absence),
      ...cut,
      note: 'absence corrected by HR after the closing',
      reason: input.reason,
      auditHelper: this.auditHelper,
    });
    return { absence: row, assignmentId: row.assignmentId, ...cut };
  }
}
