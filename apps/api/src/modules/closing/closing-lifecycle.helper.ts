/** Handles audited manual review, approval, and reopen transitions for closing periods. */
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { ClosingPeriod, Prisma } from '@cueq/database';
import { ClosingLockSource, ClosingStatus, Role, WorkflowType } from '@cueq/database';
import { ClosingReasonSchema } from '@cueq/contracts';
import { applyCutoffLock } from '@cueq/domain';
import { currentPeople } from '../../application/authorization/effective-unit.js';
import { PrismaService } from '../../persistence/prisma.service.js';
import { parseRequest } from '../../platform/http/validation/zod-validation.pipe.js';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import { AuditHelper, EventOutboxHelper } from '../audit/public.js';
import { toCoreClosingStatus } from '../../platform/transactions/closing-lock.helper.js';
import { HR_LIKE_ROLES, PersonHelper } from '../people/public.js';
import { ClosingChecklistHelper } from './closing-checklist.helper.js';
import {
  lockClosingPeriodWrites,
  lockEmploymentPopulationWrites,
} from '../../platform/transactions/transaction-lock.helper.js';
import { allowManualReviewStart } from './closing-config.js';
import { LONG_TRANSACTION_OPTIONS } from '../../platform/transactions/transaction-options.js';
import { toClosingActorRole, toPersistenceClosingStatus } from './closing-mapping.js';

function toCoreClosingPeriod(period: ClosingPeriod) {
  return { ...period, status: toCoreClosingStatus(period.status) };
}

/** The requests a team lead decides; a deputy for any of them stands in for the lead here too. */
const LEAD_WORKFLOW_TYPES = [
  WorkflowType.LEAVE_REQUEST,
  WorkflowType.BOOKING_CORRECTION,
  WorkflowType.OVERTIME_APPROVAL,
];

function assertEmergencyReviewStart(role: Role): void {
  if (!allowManualReviewStart()) {
    throw new ForbiddenException(
      'Manual review start is disabled. Enable CLOSING_ALLOW_MANUAL_REVIEW_START for emergency use.',
    );
  }
  if (role !== Role.ADMIN) {
    throw new ForbiddenException('Manual review start is restricted to ADMIN role.');
  }
}

/**
 * Applies manual closing-status transitions and emits their audit evidence.
 * Automatic cutoff and payroll export use their dedicated transactional helpers.
 */
@Injectable()
export class ClosingLifecycleHelper {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PersonHelper) private readonly personHelper: PersonHelper,
    @Inject(AuditHelper) private readonly auditHelper: AuditHelper,
    @Inject(EventOutboxHelper) private readonly eventOutboxHelper: EventOutboxHelper,
    @Inject(ClosingChecklistHelper) private readonly checklistHelper: ClosingChecklistHelper,
  ) {}

  /**
   * Applies a closing-period state transition, persists the update, and writes
   * an audit entry. Throws BadRequestException if the transition is invalid.
   */
  private async applyTransitionWithAudit(opts: {
    period: ClosingPeriod;
    action: 'ADVANCE_TO_REVIEW' | 'APPROVE' | 'EXPORT' | 'REOPEN' | 'POST_CLOSE_CORRECTION';
    actorId: string;
    actorRole: ReturnType<typeof toClosingActorRole>;
    checklistHasErrors: boolean;
    dbData: Prisma.ClosingPeriodUpdateInput;
    auditAction: string;
    auditAfter: Prisma.JsonObject;
    reason?: string;
    tx: Prisma.TransactionClient;
  }): Promise<ClosingPeriod> {
    const transition = applyCutoffLock({
      currentStatus: toCoreClosingStatus(opts.period.status),
      action: opts.action,
      actorRole: opts.actorRole,
      checklistHasErrors: opts.checklistHasErrors,
    });

    if (transition.violations.length > 0) {
      throw new BadRequestException({
        statusCode: 400,
        error: 'Bad Request',
        message: transition.violations.map((violation) => violation.message).join('; '),
        details: transition.violations,
      });
    }

    const updated = await opts.tx.closingPeriod.update({
      where: { id: opts.period.id },
      data: {
        status: toPersistenceClosingStatus(transition.nextStatus),
        ...opts.dbData,
      },
    });

    await this.auditHelper.appendAudit(
      {
        actorId: opts.actorId,
        action: opts.auditAction,
        entityType: 'ClosingPeriod',
        entityId: updated.id,
        before: { status: opts.period.status },
        after: opts.auditAfter,
        reason: opts.reason,
      },
      opts.tx,
    );

    return updated;
  }

  async startClosingReview(user: AuthenticatedIdentity, closingPeriodId: string) {
    const actor = await this.personHelper.personForUser(user);
    if (!HR_LIKE_ROLES.has(user.role)) {
      throw new ForbiddenException('Only HR/Admin can start the review of a closing period.');
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      await lockClosingPeriodWrites(tx, closingPeriodId);
      await lockEmploymentPopulationWrites(tx);
      const period = await tx.closingPeriod.findUnique({ where: { id: closingPeriodId } });
      if (!period) {
        throw new NotFoundException('Closing period not found.');
      }
      // A reopened period waits for HR; any other one is the job's, apart from emergencies.
      if (!period.reopenedAt) assertEmergencyReviewStart(user.role);
      const now = new Date();

      return this.applyTransitionWithAudit({
        period,
        action: 'ADVANCE_TO_REVIEW',
        actorId: actor.id,
        actorRole: toClosingActorRole(actor.role),
        checklistHasErrors: false,
        dbData: {
          lockedAt: now,
          lockSource: ClosingLockSource.MANUAL_REVIEW_START,
          reopenedAt: null,
        },
        auditAction: 'CLOSING_REVIEW_STARTED',
        auditAfter: {
          status: toPersistenceClosingStatus('REVIEW'),
          lockSource: ClosingLockSource.MANUAL_REVIEW_START,
          lockedAt: now.toISOString(),
        },
        tx,
      });
    });

    return toCoreClosingPeriod(updated);
  }

  async leadApproveClosing(
    user: AuthenticatedIdentity,
    closingPeriodId: string,
    payload?: unknown,
  ) {
    const actor = await this.personHelper.personForUser(user);
    const { reason } = parseRequest(ClosingReasonSchema, payload ?? {});

    const updated = await this.prisma.$transaction(async (tx) => {
      await lockClosingPeriodWrites(tx, closingPeriodId);
      const period = await tx.closingPeriod.findUnique({ where: { id: closingPeriodId } });
      if (!period) throw new NotFoundException('Closing period not found.');
      if (!period.organizationUnitId) {
        throw new BadRequestException('Global closing periods do not require team-lead approval.');
      }
      const override = await this.resolveLeadSignature(
        tx,
        { id: actor.id, role: user.role, organizationUnitId: actor.organizationUnitId },
        period.organizationUnitId,
        reason,
      );
      if (period.status !== ClosingStatus.REVIEW) {
        throw new BadRequestException('Lead approval is only valid while period is in REVIEW.');
      }
      if (period.leadApprovedAt) return period;

      const approved = await tx.closingPeriod.update({
        where: { id: period.id },
        data: {
          leadApprovedAt: new Date(),
          leadApprovedById: actor.id,
          leadApprovalOverrideReason: override,
        },
      });
      await this.auditHelper.appendAudit(
        {
          actorId: actor.id,
          action: 'CLOSING_LEAD_APPROVED',
          entityType: 'ClosingPeriod',
          entityId: approved.id,
          before: { leadApprovedAt: null, leadApprovedById: period.leadApprovedById ?? null },
          after: {
            leadApprovedAt: approved.leadApprovedAt?.toISOString() ?? null,
            leadApprovedById: approved.leadApprovedById ?? null,
            override: override !== null,
          },
          reason,
        },
        tx,
      );
      return approved;
    });

    return toCoreClosingPeriod(updated);
  }

  /**
   * Who may sign for the unit: its lead, a deputy of a current lead, or HR instead of them.
   * Returns the reason if this is such an override by HR.
   */
  private async resolveLeadSignature(
    tx: Prisma.TransactionClient,
    actor: { id: string; role: Role; organizationUnitId: string },
    organizationUnitId: string,
    reason: string | undefined,
  ): Promise<string | null> {
    if (actor.role === Role.TEAM_LEAD && actor.organizationUnitId === organizationUnitId) {
      return null;
    }
    const leads = await currentPeople(tx, { roles: [Role.TEAM_LEAD], organizationUnitId });
    const now = new Date();
    const delegation = await tx.workflowDelegationRule.findFirst({
      where: {
        delegateId: actor.id,
        delegatorId: { in: leads.map((lead) => lead.id) },
        isActive: true,
        activeFrom: { lte: now },
        AND: [
          { OR: [{ activeTo: null }, { activeTo: { gte: now } }] },
          { OR: [{ organizationUnitId: null }, { organizationUnitId }] },
          { OR: [{ workflowType: null }, { workflowType: { in: LEAD_WORKFLOW_TYPES } }] },
        ],
      },
      select: { id: true },
    });
    if (delegation) return null;
    if (!HR_LIKE_ROLES.has(actor.role)) {
      throw new ForbiddenException(
        'Only the team lead of this unit, their deputy, or HR can sign off this period.',
      );
    }
    if (!reason) {
      throw new BadRequestException({
        code: 'CLOSING_LEAD_OVERRIDE_REASON_REQUIRED',
        message: 'Enter the reason why you sign off instead of the team lead.',
      });
    }
    return reason;
  }

  async reopenClosing(user: AuthenticatedIdentity, closingPeriodId: string, payload?: unknown) {
    if (!HR_LIKE_ROLES.has(user.role)) {
      throw new ForbiddenException('Only HR/Admin can reopen closing periods.');
    }
    const { reason } = parseRequest(ClosingReasonSchema, payload ?? {});

    const actor = await this.personHelper.personForUser(user);
    const updated = await this.prisma.$transaction(async (tx) => {
      await lockClosingPeriodWrites(tx, closingPeriodId);
      const period = await tx.closingPeriod.findUnique({ where: { id: closingPeriodId } });
      if (!period) throw new NotFoundException('Closing period not found.');
      // Payroll has received numbers of this month; only a correction may change them now.
      if (await tx.exportRun.count({ where: { closingPeriodId } })) {
        throw new ConflictException({
          code: 'CLOSING_ALREADY_EXPORTED',
          message:
            'This month has been exported and cannot be reopened. Request a post-close correction instead.',
        });
      }
      return this.applyTransitionWithAudit({
        period,
        action: 'REOPEN',
        actorId: actor.id,
        actorRole: toClosingActorRole(actor.role),
        checklistHasErrors: false,
        dbData: {
          leadApprovedAt: null,
          leadApprovedById: null,
          leadApprovalOverrideReason: null,
          hrApprovedAt: null,
          hrApprovedById: null,
          lockedAt: null,
          lockSource: null,
          reopenedAt: new Date(),
        },
        auditAction: 'CLOSING_REOPENED',
        auditAfter: { leadApprovedAt: null, hrApprovedAt: null, lockedAt: null, lockSource: null },
        reason,
        tx,
      });
    });

    return toCoreClosingPeriod(updated);
  }

  async approveClosing(user: AuthenticatedIdentity, closingPeriodId: string) {
    if (!HR_LIKE_ROLES.has(user.role)) {
      throw new ForbiddenException('Only HR/Admin can approve closing periods.');
    }

    const actor = await this.personHelper.personForUser(user);
    const now = new Date();
    // Filled when errors stop the approval; reported after the rollback, so the event survives.
    const refused: Array<() => Promise<void>> = [];
    const approve = async (tx: Prisma.TransactionClient) => {
      await lockClosingPeriodWrites(tx, closingPeriodId);
      await lockEmploymentPopulationWrites(tx);
      const period = await tx.closingPeriod.findUnique({ where: { id: closingPeriodId } });
      if (!period) throw new NotFoundException('Closing period not found.');
      if (period.organizationUnitId && !period.leadApprovedAt) {
        throw new BadRequestException(
          'Team-lead approval is required before HR can finalize this closing period.',
        );
      }
      // Two signatures mean two people, above all when HR signed in place of the lead.
      if (period.organizationUnitId && period.leadApprovedById === actor.id) {
        throw new ForbiddenException({
          code: 'CLOSING_SECOND_APPROVER_REQUIRED',
          message:
            'You signed off for the team lead. Ask another HR user to give the final approval.',
        });
      }

      const checklist = await this.checklistHelper.evaluate(tx, period);
      if (checklist.hasErrors && period.status === ClosingStatus.REVIEW) {
        refused.push(() => this.checklistHelper.reportViolations(period, checklist));
      }
      const approved = await this.applyTransitionWithAudit({
        period,
        action: 'APPROVE',
        actorId: actor.id,
        actorRole: toClosingActorRole(actor.role),
        checklistHasErrors: checklist.hasErrors,
        dbData: {
          hrApprovedAt: now,
          hrApprovedById: actor.id,
          closedAt: now,
          closedById: actor.id,
          lockedAt: period.lockedAt ?? now,
          lockSource: period.lockSource ?? ClosingLockSource.MANUAL_REVIEW_START,
        },
        auditAction: 'CLOSING_APPROVED',
        auditAfter: { hrApprovedAt: now.toISOString(), hrApprovedById: actor.id },
        tx,
      });
      await this.eventOutboxHelper.enqueueDomainEvent(
        {
          eventType: 'closing.completed',
          aggregateType: 'ClosingPeriod',
          aggregateId: approved.id,
          payload: {
            status: toCoreClosingStatus(approved.status),
            organizationUnitId: approved.organizationUnitId,
          },
        },
        tx,
      );
      return approved;
    };

    try {
      return toCoreClosingPeriod(await this.prisma.$transaction(approve, LONG_TRANSACTION_OPTIONS));
    } catch (error) {
      for (const report of refused) await report();
      throw error;
    }
  }
}
