import { cursorPage, cursorWhere } from '../../persistence/queries/cursor-page.js';
/** Owns absence, leave-adjustment, approval, and balance operations. */
import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AbsenceStatus, Role, WorkflowType, type AbsenceType } from '@cueq/database';
import { countAssignmentWorkingDays } from '@cueq/domain';
import {
  PlanningConflictsQuerySchema,
  CreateAbsenceSchema,
  AbsenceQuerySchema,
  CreateLeaveAdjustmentSchema,
  LeaveAdjustmentQuerySchema,
} from '@cueq/contracts';
import { PrismaService } from '../../persistence/prisma.service.js';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import {
  WORKFLOW_RUNTIME_PORT,
  type WorkflowRuntimePort,
} from '../../application/ports/workflow-runtime.port.js';
import {
  INBOX_NOTIFICATIONS_PORT,
  type InboxNotificationsPort,
} from '../../application/ports/inbox-notifications.port.js';
import { absencePlanningConflicts, warnPlannersAboutAbsence } from './absence-planning.js';
import { AuditHelper } from '../audit/public.js';
import {
  PersonHelper,
  AssignmentHelper,
  ABSENCE_TYPES_WITH_APPROVAL,
  ABSENCE_TYPES_AUTO_APPROVED,
  assertHrLikeRole,
  assertCanActForPerson,
  requiredHolidays,
  HR_LIKE_ROLES,
} from '../people/public.js';
import { ClosingLockHelper } from '../../platform/transactions/closing-lock.helper.js';
import { parseRequest } from '../../platform/http/validation/zod-validation.pipe.js';
import { LeaveBalanceHelper } from './leave-balance.helper.js';
import { canSeeAbsenceNote, toAbsenceResponse } from './absence-response.mapper.js';
import { isChangeRequest, OPEN_WORKFLOW_STATUSES } from './absence-cancel.writer.js';
import { writeAbsenceCreation } from './absence-create.writer.js';
import { listPersonAbsences } from './absence-person-list.js';
import { assertOverlapsYear, writeLeaveAdjustment } from './absence-leave-adjustment.writer.js';
import {
  berlinDate,
  teamCalendarDateRange,
  teamCalendarStatuses,
  toTeamCalendarEntry,
  unitDays,
  visibleDays,
} from './absence-calendar.query.js';
import { addDays, isoDay } from './absence-days.service.js';

/** How far back employees record their own sickness; anything older goes through HR. */
const SICK_SELF_SERVICE_DAYS = 31;

/**
 * Owns absence and leave-adjustment mutations, including visibility, approval, closing-lock, and audit rules.
 * Mutating paths serialize person writes so balances and workflow state cannot diverge.
 */
@Injectable()
export class AbsenceDomainService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PersonHelper) private readonly personHelper: PersonHelper,
    @Inject(AssignmentHelper) private readonly assignmentHelper: AssignmentHelper,
    @Inject(AuditHelper) private readonly auditHelper: AuditHelper,
    @Inject(ClosingLockHelper) private readonly closingLockHelper: ClosingLockHelper,
    @Inject(WORKFLOW_RUNTIME_PORT) private readonly workflowRuntimeService: WorkflowRuntimePort,
    @Inject(LeaveBalanceHelper) private readonly leaveBalanceHelper: LeaveBalanceHelper,
    @Inject(INBOX_NOTIFICATIONS_PORT) private readonly notifications: InboxNotificationsPort,
  ) {}

  async createAbsence(user: AuthenticatedIdentity, payload: unknown): Promise<unknown> {
    const actor = await this.personHelper.personForUser(user);
    const parsed = parseRequest(CreateAbsenceSchema, payload);

    assertCanActForPerson(user, actor.id, parsed.personId);
    if (
      parsed.type === 'SICK' &&
      !HR_LIKE_ROLES.has(user.role) &&
      parsed.startDate < isoDay(addDays(new Date(berlinDate()), -SICK_SELF_SERVICE_DAYS))
    ) {
      throw new BadRequestException({
        code: 'SICK_TOO_FAR_BACK',
        message: `Sickness that began more than ${SICK_SELF_SERVICE_DAYS} days ago is recorded by HR. Ask HR to enter it.`,
      });
    }

    const start = new Date(`${parsed.startDate}T00:00:00.000Z`);
    const end = new Date(`${parsed.endDate}T00:00:00.000Z`);
    const endExclusive = new Date(end.getTime() + 86_400_000);
    const resolved = await this.assignmentHelper.resolveInterval(
      parsed.personId,
      start,
      endExclusive,
      parsed.assignmentId,
    );
    const closingAttempt = {
      actorId: actor.id,
      organizationUnitId: resolved.organizationUnitId,
      from: start,
      to: end,
      attemptedAction: 'ABSENCE_CREATE',
      entityType: 'Absence',
      entityId: `${parsed.personId}:${parsed.startDate}:${parsed.endDate}`,
    };
    await this.closingLockHelper.assertClosingPeriodUnlockedForRange(closingAttempt);

    const daySpan = countAssignmentWorkingDays({
      startDate: parsed.startDate,
      endDate: parsed.endDate,
      workingDays: resolved.term.workingDays,
      holidayDates: requiredHolidays(
        resolved.term.holidayCalendar,
        parsed.startDate,
        parsed.endDate,
      ),
    });
    const requestedType = parsed.type as AbsenceType;
    const status = ABSENCE_TYPES_AUTO_APPROVED.has(requestedType)
      ? AbsenceStatus.APPROVED
      : AbsenceStatus.REQUESTED;

    const requiresApproval =
      status === AbsenceStatus.REQUESTED && ABSENCE_TYPES_WITH_APPROVAL.has(requestedType);

    const absence = await this.prisma
      .$transaction(async (tx) => {
        const created = await writeAbsenceCreation(tx, {
          notifications: this.notifications,
          actorId: actor.id,
          parsed,
          resolved,
          start,
          end,
          endExclusive,
          daySpan,
          status,
          requiresApproval,
          assignmentHelper: this.assignmentHelper,
          assertClosingUnlocked: (transaction) =>
            this.closingLockHelper.assertClosingPeriodUnlockedForRangeInTransaction(
              { organizationUnitId: resolved.organizationUnitId, from: start, to: end },
              transaction,
            ),
          assertDaysUnlocked: (transaction, organizationUnitId, from, to) =>
            this.closingLockHelper.assertClosingPeriodUnlockedForRangeInTransaction(
              { organizationUnitId, from, to },
              transaction,
            ),
          workflowRuntimeService: this.workflowRuntimeService,
          auditHelper: this.auditHelper,
        });
        // What needs no approval takes effect now.
        if (created.status === AbsenceStatus.APPROVED) {
          await warnPlannersAboutAbsence(this.notifications, tx, created);
        }
        return created;
      })
      .catch((error: unknown) =>
        this.closingLockHelper.rethrowWithDurableClosingAudit(error, closingAttempt),
      );

    return toAbsenceResponse(absence, canSeeAbsenceNote(user, actor.id, absence));
  }

  async listMyAbsences(user: AuthenticatedIdentity, query: unknown = {}): Promise<unknown> {
    const person = await this.personHelper.personForUser(user);

    const parsed = parseRequest(AbsenceQuerySchema, query);
    // The dates filter the list; they are no date at which the appointment has to be valid.
    const assignment = await this.assignmentHelper.selectAssignment(person.id, parsed.assignmentId);
    const absences = await this.prisma.absence.findMany({
      where: {
        personId: person.id,
        assignmentId: assignment.id,
        status: parsed.status,
        startDate: parsed.to ? { lte: new Date(parsed.to) } : undefined,
        endDate: parsed.from ? { gte: new Date(parsed.from) } : undefined,
        AND: [cursorWhere('startDate', parsed.cursor)],
      },
      orderBy: [{ startDate: 'asc' }, { id: 'asc' }],
      take: parsed.limit + 1,
    });
    const waiting = await this.waitingChanges(absences.map((absence) => absence.id));
    return cursorPage(
      absences,
      parsed.limit,
      'startDate',
      (row) => row.startDate,
      (row) => ({ ...toAbsenceResponse(row, true), changeRequestId: waiting.get(row.id) }),
    );
  }

  async listOfPerson(user: AuthenticatedIdentity, query: unknown) {
    const actor = await this.personHelper.personForUser(user);
    return listPersonAbsences(
      this.prisma,
      this.auditHelper,
      { id: actor.id, role: user.role },
      query,
    );
  }

  /** Requests to take back days that an approver has not decided yet, by absence. */
  private async waitingChanges(absenceIds: string[]): Promise<Map<string, string>> {
    const open = await this.prisma.workflowInstance.findMany({
      where: {
        type: WorkflowType.LEAVE_REQUEST,
        entityType: 'Absence',
        entityId: { in: absenceIds },
        status: { in: OPEN_WORKFLOW_STATUSES },
      },
      select: { id: true, entityId: true, requestPayload: true },
    });
    return new Map(
      open.filter(isChangeRequest).map((workflow) => [workflow.entityId, workflow.id]),
    );
  }

  async getAbsenceById(user: AuthenticatedIdentity, absenceId: string): Promise<unknown> {
    const actor = await this.personHelper.personForUser(user);
    const absence = await this.prisma.absence.findUnique({ where: { id: absenceId } });
    if (!absence) throw new NotFoundException('Absence not found.');
    assertCanActForPerson(user, actor.id, absence.personId);
    return toAbsenceResponse(absence, canSeeAbsenceNote(user, actor.id, absence));
  }

  async planningConflicts(user: AuthenticatedIdentity, absenceId: string, query: unknown) {
    const actor = await this.personHelper.personForUser(user);
    const { assignmentId } = parseRequest(PlanningConflictsQuerySchema, query);
    return absencePlanningConflicts(
      this.prisma,
      { id: actor.id, role: user.role, assignmentId },
      absenceId,
    );
  }

  async leaveBalance(
    user: AuthenticatedIdentity,
    year?: number,
    asOfDate?: string,
    assignmentId?: string,
  ) {
    return this.leaveBalanceHelper.leaveBalance(user, year, asOfDate, assignmentId);
  }

  async createLeaveAdjustment(user: AuthenticatedIdentity, payload: unknown) {
    assertHrLikeRole(user);
    const actor = await this.personHelper.personForUser(user);
    const parsed = parseRequest(CreateLeaveAdjustmentSchema, payload);
    if (parsed.personId === actor.id) {
      throw new ForbiddenException('Leave balances cannot be adjusted for yourself.');
    }

    const assignment = await this.assignmentHelper.selectAssignment(
      parsed.personId,
      parsed.assignmentId,
    );
    assertOverlapsYear(assignment, parsed.year);
    // A balance entry is no time record of a month, so closing periods do not lock it.
    const adjustment = await this.prisma.$transaction((tx) =>
      writeLeaveAdjustment(tx, {
        actorId: actor.id,
        parsed: { ...parsed, assignmentId: assignment.id },
        assignmentHelper: this.assignmentHelper,
        auditHelper: this.auditHelper,
      }),
    );

    return {
      ...adjustment,
      deltaDays: Number(adjustment.deltaDays),
    };
  }

  async listLeaveAdjustments(user: AuthenticatedIdentity, query: unknown) {
    assertHrLikeRole(user);
    const parsed = parseRequest(LeaveAdjustmentQuerySchema, query);
    const assignmentId = parsed.personId
      ? (await this.assignmentHelper.selectAssignment(parsed.personId, parsed.assignmentId)).id
      : parsed.assignmentId;

    const adjustments = await this.prisma.leaveAdjustment.findMany({
      where: {
        personId: parsed.personId,
        assignmentId,
        year: parsed.year,
      },
      orderBy: [{ year: 'desc' }, { createdAt: 'desc' }],
    });

    return adjustments.map((adjustment) => ({
      ...adjustment,
      deltaDays: Number(adjustment.deltaDays),
    }));
  }

  async teamCalendar(
    user: AuthenticatedIdentity,
    query: { assignmentId?: string; start?: string; end?: string },
  ) {
    const person = await this.personHelper.personForUser(user);
    const { startDate, endDate } = teamCalendarDateRange(query.start, query.end);
    if (query.assignmentId) {
      await this.assignmentHelper.selectAssignment(person.id, query.assignmentId);
    }
    const own = await this.prisma.employmentAssignment.findMany({
      where: { personId: person.id, id: query.assignmentId },
      include: { terms: true },
    });
    const range = { from: isoDay(startDate), to: isoDay(endDate) };
    const memberDays = own
      .flatMap(unitDays)
      .filter((days) => days.from <= range.to && days.to >= range.from);
    const unitIds = [...new Set(memberDays.map((days) => days.unitId))];
    if (!unitIds.length) return [];
    const absences = await this.prisma.absence.findMany({
      where: {
        assignment: {
          terms: {
            some: {
              organizationUnitId: { in: unitIds },
              AND: [
                { OR: [{ effectiveFrom: null }, { effectiveFrom: { lte: endDate } }] },
                { OR: [{ effectiveTo: null }, { effectiveTo: { gt: startDate } }] },
              ],
            },
          },
        },
        status: { in: teamCalendarStatuses(user.role) },
        startDate: { lte: endDate },
        endDate: { gte: startDate },
      },
      include: { person: true, assignment: { include: { terms: true } } },
      orderBy: { startDate: 'asc' },
    });

    return absences
      .flatMap((absence) =>
        unitIds.flatMap((unitId) => {
          // A lead is a lead of one unit; in every other unit they see what an employee sees.
          const role =
            user.role === Role.TEAM_LEAD && unitId !== person.organizationUnitId
              ? Role.EMPLOYEE
              : user.role;
          if (!teamCalendarStatuses(role).includes(absence.status)) return [];
          return visibleDays(absence, unitId, memberDays, range).map((days) => ({
            ...toTeamCalendarEntry(absence, role),
            ...days,
          }));
        }),
      )
      .sort((left, right) => left.startDate.localeCompare(right.startDate));
  }
}
