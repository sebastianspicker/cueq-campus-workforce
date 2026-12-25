/** Owns absence mutations caused by an approved workflow. */
import { BadRequestException, ConflictException, Inject, Injectable } from '@nestjs/common';
import { AbsenceStatus, WorkflowType } from '@cueq/database';
import type {
  AbsenceWorkflowEffectsPort,
  WorkflowEffectInput,
} from '../../application/ports/workflow-side-effects.port.js';
import { AbsenceChangeRequestPayloadSchema } from '@cueq/contracts';
import {
  INBOX_NOTIFICATIONS_PORT,
  type InboxNotificationsPort,
} from '../../application/ports/inbox-notifications.port.js';
import { AuditHelper } from '../audit/public.js';
import { warnPlannersAboutAbsence } from './absence-planning.js';
import { berlinDate } from './absence-calendar.query.js';
import { clipToAbsence, mayStillBeWithdrawn, removeAbsenceDays } from './absence-cancel.writer.js';

function nextAbsenceStatus(action: WorkflowEffectInput['action']): AbsenceStatus | null {
  const statuses: Partial<Record<WorkflowEffectInput['action'], AbsenceStatus>> = {
    APPROVE: AbsenceStatus.APPROVED,
    REJECT: AbsenceStatus.REJECTED,
    CANCEL: AbsenceStatus.CANCELLED,
  };
  return statuses[action] ?? null;
}

function mutableAbsenceStatus(nextStatus: AbsenceStatus) {
  return nextStatus === AbsenceStatus.CANCELLED
    ? { in: [AbsenceStatus.REQUESTED, AbsenceStatus.APPROVED] }
    : AbsenceStatus.REQUESTED;
}

function absenceAuditAction(nextStatus: AbsenceStatus) {
  if (nextStatus === AbsenceStatus.APPROVED) return 'ABSENCE_APPROVED';
  if (nextStatus === AbsenceStatus.REJECTED) return 'ABSENCE_REJECTED';
  return 'ABSENCE_CANCELLED';
}

@Injectable()
export class WorkflowAbsenceEffectsService implements AbsenceWorkflowEffectsPort {
  constructor(
    @Inject(AuditHelper) private readonly auditHelper: AuditHelper,
    @Inject(INBOX_NOTIFICATIONS_PORT) private readonly notifications: InboxNotificationsPort,
  ) {}

  async applyWorkflowEffect({ actorId, action, decision, reason, tx }: WorkflowEffectInput) {
    if (decision.type !== WorkflowType.LEAVE_REQUEST || decision.entityType !== 'Absence') return;

    const request = AbsenceChangeRequestPayloadSchema.safeParse(decision.requestPayload);
    if (request.success) {
      // Rejecting or withdrawing the request leaves the absence as it is.
      if (action === 'APPROVE') {
        await this.applyChangeRequest(actorId, decision, request.data, tx);
      }
      return;
    }

    const nextStatus = nextAbsenceStatus(action);
    if (!nextStatus) return;

    const current = await tx.absence.findUnique({
      where: { id: decision.entityId },
      select: {
        status: true,
        personId: true,
        assignmentId: true,
        type: true,
        startDate: true,
        endDate: true,
      },
    });
    if (!current) return;
    if (!decision.assignmentId || decision.assignmentId !== current.assignmentId) {
      throw new BadRequestException('Absence appointment does not match its workflow.');
    }
    const result = await tx.absence.updateMany({
      where: {
        id: decision.entityId,
        assignmentId: decision.assignmentId,
        status: mutableAbsenceStatus(nextStatus),
      },
      data: { status: nextStatus },
    });
    if (result.count === 0) return;

    await this.auditHelper.appendAudit(
      {
        actorId,
        action: absenceAuditAction(nextStatus),
        entityType: 'Absence',
        entityId: decision.entityId,
        before: { status: current?.status ?? null },
        after: { status: nextStatus },
        reason,
      },
      tx,
    );
    if (nextStatus === AbsenceStatus.APPROVED) {
      await warnPlannersAboutAbsence(this.notifications, tx, current);
    }
  }

  private async applyChangeRequest(
    actorId: string,
    decision: WorkflowEffectInput['decision'],
    request: { removeFrom: string; removeTo: string },
    tx: WorkflowEffectInput['tx'],
  ) {
    const absence = await tx.absence.findUnique({ where: { id: decision.entityId } });
    if (!absence || absence.status !== AbsenceStatus.APPROVED) return;
    if (decision.assignmentId !== absence.assignmentId) {
      throw new BadRequestException('Absence appointment does not match its workflow.');
    }
    const cut = clipToAbsence(absence, new Date(request.removeFrom), new Date(request.removeTo));
    if (!cut) return;
    if (!mayStillBeWithdrawn(absence, cut.from, berlinDate())) {
      throw new ConflictException({
        code: 'ABSENCE_ALREADY_STARTED',
        message: 'These days have already begun. Reject the request and ask HR to change them.',
      });
    }
    const whole =
      cut.from.getTime() === absence.startDate.getTime() &&
      cut.to.getTime() === absence.endDate.getTime();
    await removeAbsenceDays(tx, {
      actorId,
      absence,
      ...cut,
      note: `absence ${whole ? 'cancelled' : 'changed'} on request of the employee, approved by the approver`,
      auditHelper: this.auditHelper,
    });
  }
}
