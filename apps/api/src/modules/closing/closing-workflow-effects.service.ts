/**
 * Opens an exported month once a second person has approved its post-close correction, and asks
 * for the lead's signature again when HR approves leave in a month under review.
 */
import { ConflictException, Inject, Injectable } from '@nestjs/common';
import { AbsenceStatus, ClosingLockSource, ClosingStatus, WorkflowType } from '@cueq/database';
import { AbsenceChangeRequestPayloadSchema } from '@cueq/contracts';
import type {
  ClosingWorkflowEffectsPort,
  WorkflowEffectInput,
} from '../../application/ports/workflow-side-effects.port.js';
import { periodCoordinate } from '../../application/time/month-boundaries.js';
import { FIRST_REVIEW } from '../../platform/transactions/closing-lock.helper.js';
import { lockClosingPeriodWrites } from '../../platform/transactions/transaction-lock.helper.js';
import { AuditHelper } from '../audit/public.js';
import {
  assertCurrentCorrectionRound,
  NO_LEAD_SIGNATURE,
  withdrawLeadSignature,
} from './closing-correction-round.js';

@Injectable()
export class ClosingWorkflowEffectsService implements ClosingWorkflowEffectsPort {
  constructor(@Inject(AuditHelper) private readonly auditHelper: AuditHelper) {}

  async applyWorkflowEffect(input: WorkflowEffectInput) {
    const { actorId, action, decision, reason, tx } = input;
    if (decision.type === WorkflowType.LEAVE_REQUEST && action === 'APPROVE') {
      return this.askLeadsAgain(input);
    }
    if (
      decision.type !== WorkflowType.POST_CLOSE_CORRECTION ||
      decision.entityType !== 'ClosingPeriod' ||
      action !== 'APPROVE'
    ) {
      return;
    }
    await lockClosingPeriodWrites(tx, decision.entityId);
    const period = await tx.closingPeriod.findUnique({ where: { id: decision.entityId } });
    const workflow = await tx.workflowInstance.findUniqueOrThrow({
      where: { id: decision.id },
      select: { createdAt: true },
    });
    if (period) assertCurrentCorrectionRound(workflow, period);
    // A second request of the same round finds the month open already, maybe signed again.
    if (period?.status === ClosingStatus.REVIEW) {
      const cleared = await withdrawLeadSignature(tx, period);
      if (cleared.leadSignatureCleared) {
        await this.auditHelper.appendAudit(
          {
            actorId,
            action: 'POST_CLOSE_CORRECTION_STARTED',
            entityType: 'ClosingPeriod',
            entityId: period.id,
            before: { leadApprovedAt: period.leadApprovedAt?.toISOString() ?? null },
            after: { leadApprovedAt: null, workflowId: decision.id },
            reason,
          },
          tx,
        );
      }
      return;
    }
    if (period?.status !== ClosingStatus.EXPORTED) {
      throw new ConflictException({
        code: 'CLOSING_CORRECTION_OUTDATED',
        message:
          'This correction request belongs to an earlier round. Request a new post-close correction.',
      });
    }

    // The numbers will change, so both signatures are due again.
    const lockedAt = new Date();
    await tx.closingPeriod.update({
      where: { id: period.id },
      data: {
        status: ClosingStatus.REVIEW,
        leadApprovedAt: null,
        leadApprovedById: null,
        leadApprovalOverrideReason: null,
        hrApprovedAt: null,
        hrApprovedById: null,
        lockedAt,
        lockSource: ClosingLockSource.HR_CORRECTION,
      },
    });
    await this.auditHelper.appendAudit(
      {
        actorId,
        action: 'POST_CLOSE_CORRECTION_STARTED',
        entityType: 'ClosingPeriod',
        entityId: period.id,
        before: { status: period.status },
        after: {
          status: ClosingStatus.REVIEW,
          lockedAt: lockedAt.toISOString(),
          workflowId: decision.id,
        },
        reason,
      },
      tx,
    );
  }

  /** Finds signatures only in a month under review, where the closing lock lets nobody but HR approve. */
  private async askLeadsAgain({ actorId, decision, reason, tx }: WorkflowEffectInput) {
    // Taking days back needs an open month and says nothing about the rest of the absence.
    if (AbsenceChangeRequestPayloadSchema.safeParse(decision.requestPayload).success) return;
    const absence = await tx.absence.findUnique({
      where: { id: decision.entityId },
      select: { status: true, assignmentId: true, startDate: true, endDate: true },
    });
    if (absence?.status !== AbsenceStatus.APPROVED) return;
    const terms = await tx.employmentTerm.findMany({
      where: {
        assignmentId: absence.assignmentId,
        AND: [
          { OR: [{ effectiveFrom: null }, { effectiveFrom: { lte: absence.endDate } }] },
          { OR: [{ effectiveTo: null }, { effectiveTo: { gt: absence.startDate } }] },
        ],
      },
      select: { organizationUnitId: true },
    });
    // The approval holds these periods shared, so no lead signs one at the same time.
    const signed = await tx.closingPeriod.findMany({
      where: {
        ...FIRST_REVIEW,
        leadApprovedAt: { not: null },
        periodStart: { lte: periodCoordinate(absence.endDate) },
        periodEnd: { gte: periodCoordinate(absence.startDate) },
        OR: [
          { organizationUnitId: null },
          { organizationUnitId: { in: terms.map((term) => term.organizationUnitId) } },
        ],
      },
      orderBy: { id: 'asc' },
    });
    for (const period of signed) {
      // Conditional, so that a month approved in the meantime keeps its signatures.
      const { count } = await tx.closingPeriod.updateMany({
        where: { id: period.id, ...FIRST_REVIEW, leadApprovedAt: { not: null } },
        data: NO_LEAD_SIGNATURE,
      });
      if (!count) continue;
      await this.auditHelper.appendAudit(
        {
          actorId,
          action: 'CLOSING_LEAD_SIGNATURE_WITHDRAWN',
          entityType: 'ClosingPeriod',
          entityId: period.id,
          before: { leadApprovedAt: period.leadApprovedAt?.toISOString() ?? null },
          after: { leadApprovedAt: null, workflowId: decision.id },
          reason,
        },
        tx,
      );
    }
  }
}
