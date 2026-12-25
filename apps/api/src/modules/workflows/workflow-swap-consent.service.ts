/** The colleague who would take over a shift accepts or declines before anyone decides the swap. */
import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { WorkflowStatus, WorkflowType } from '@cueq/database';
import { ShiftSwapConsentSchema, ShiftSwapRequestSchema } from '@cueq/contracts';
import {
  INBOX_NOTIFICATIONS_PORT,
  type InboxNotificationsPort,
} from '../../application/ports/inbox-notifications.port.js';
import { PrismaService } from '../../persistence/prisma.service.js';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import { parseRequest } from '../../platform/http/validation/zod-validation.pipe.js';
import { AuditHelper } from '../audit/public.js';
import { PersonHelper } from '../people/public.js';
import { assertShiftSwappable, hasSwapConsent } from '../scheduling/public.js';

const OPEN_STATUSES: WorkflowStatus[] = [
  WorkflowStatus.DRAFT,
  WorkflowStatus.SUBMITTED,
  WorkflowStatus.PENDING,
  WorkflowStatus.ESCALATED,
];

@Injectable()
export class WorkflowSwapConsentService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PersonHelper) private readonly personHelper: PersonHelper,
    @Inject(AuditHelper) private readonly auditHelper: AuditHelper,
    @Inject(INBOX_NOTIFICATIONS_PORT) private readonly notifications: InboxNotificationsPort,
  ) {}

  /** Swaps waiting for the caller's answer, for shifts that have not started. */
  async pending(user: AuthenticatedIdentity) {
    const person = await this.personHelper.personForUser(user);
    const workflows = await this.prisma.workflowInstance.findMany({
      where: {
        type: WorkflowType.SHIFT_SWAP,
        status: { in: OPEN_STATUSES },
        requestPayload: { path: ['toPersonId'], equals: person.id },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const open = workflows.map((workflow) => ({
      workflow,
      request: ShiftSwapRequestSchema.parse(workflow.requestPayload),
    }));
    const shifts = await this.prisma.shift.findMany({
      where: {
        id: { in: open.map(({ request }) => request.shiftId) },
        startTime: { gt: new Date() },
      },
      include: {
        roster: {
          select: { organizationUnitId: true, organizationUnit: { select: { name: true } } },
        },
      },
    });
    const people = await this.prisma.person.findMany({
      where: { id: { in: open.map(({ request }) => request.fromPersonId) } },
      select: { id: true, firstName: true, lastName: true },
    });

    return {
      items: open.flatMap(({ workflow, request }) => {
        const shift = shifts.find((entry) => entry.id === request.shiftId);
        const from = people.find((entry) => entry.id === request.fromPersonId);
        if (!shift || !from || hasSwapConsent(workflow.requestPayload, shift)) return [];
        return [
          {
            workflowId: workflow.id,
            shiftId: shift.id,
            startTime: shift.startTime.toISOString(),
            endTime: shift.endTime.toISOString(),
            shiftType: shift.shiftType,
            organizationUnitId: shift.roster.organizationUnitId,
            organizationUnitName: shift.roster.organizationUnit.name,
            fromPersonId: from.id,
            fromPersonName: `${from.firstName} ${from.lastName}`,
            reason: request.reason,
          },
        ];
      }),
    };
  }

  /** Declining ends the request. */
  async answer(user: AuthenticatedIdentity, workflowId: string, payload: unknown) {
    const person = await this.personHelper.personForUser(user);
    const { accept } = parseRequest(ShiftSwapConsentSchema, payload);

    return this.prisma.$transaction(async (tx) => {
      const workflow = await tx.workflowInstance.findUnique({ where: { id: workflowId } });
      if (
        workflow?.type !== WorkflowType.SHIFT_SWAP ||
        Reflect.get(Object(workflow.requestPayload), 'toPersonId') !== person.id
      ) {
        throw new NotFoundException('Shift-swap request not found.');
      }
      const closed = new ConflictException({
        code: 'SHIFT_SWAP_ALREADY_ANSWERED',
        message: 'This swap request has already been answered or decided.',
      });
      if (!OPEN_STATUSES.includes(workflow.status)) throw closed;
      const request = ShiftSwapRequestSchema.parse(workflow.requestPayload);
      const shift = await tx.shift.findUnique({ where: { id: request.shiftId } });
      if (hasSwapConsent(workflow.requestPayload, shift)) throw closed;
      let agreedTo = {};
      if (accept) {
        if (!shift) throw new NotFoundException('Shift not found.');
        await assertShiftSwappable(tx, shift, request.fromPersonId);
        agreedTo = {
          targetConsentAt: new Date().toISOString(),
          consentShiftStart: shift.startTime.toISOString(),
          consentShiftEnd: shift.endTime.toISOString(),
        };
      }

      const changed = await tx.workflowInstance.updateMany({
        where: { id: workflow.id, status: workflow.status },
        data: accept
          ? { requestPayload: { ...(workflow.requestPayload as object), ...agreedTo } }
          : {
              status: WorkflowStatus.CANCELLED,
              decisionReason: 'Declined by the colleague asked to take the shift.',
              decidedAt: new Date(),
            },
      });
      if (changed.count !== 1) throw closed;

      await this.auditHelper.appendAudit(
        {
          actorId: person.id,
          action: accept ? 'SHIFT_SWAP_CONSENT_GIVEN' : 'SHIFT_SWAP_CONSENT_DECLINED',
          entityType: 'WorkflowInstance',
          entityId: workflow.id,
          after: { shiftId: request.shiftId, fromPersonId: request.fromPersonId },
        },
        tx,
      );
      if (!accept && shift) {
        await this.notifications.append(tx, [
          {
            recipientId: workflow.requesterId,
            resourceType: 'Roster',
            resourceId: shift.rosterId,
            messageCode: 'SHIFT_SWAP_DECLINED',
            dedupeKey: `swap-declined:${workflow.id}`,
          },
        ]);
      }
      return { workflowId: workflow.id, accepted: accept };
    });
  }
}
