/** Stable appointment administration with append-only effective configuration. */
import { isDeepStrictEqual } from 'node:util';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  AbsenceStatus,
  AbsenceType,
  ClosingStatus,
  WorkflowStatus,
  WorkflowType,
  type EmploymentAssignment,
  type EmploymentTerm,
  type Prisma,
} from '@cueq/database';
import {
  AssignmentQuerySchema,
  ChangeEmploymentEndDateSchema,
  SetOpeningValuesSchema,
  CreateEmploymentAssignmentSchema,
  CreateEmploymentTermSchema,
  CursorQuerySchema,
  ExemptTermFromRecordingSchema,
  type EmploymentReviewItem,
  type HrCapability,
  type CapabilityScope,
} from '@cueq/contracts';
import {
  ABSENCE_DAYS_PORT,
  type AbsenceDaysPort,
} from '../../application/ports/absence-days.port.js';
import {
  WORKFLOW_RUNTIME_PORT,
  type WorkflowRuntimePort,
} from '../../application/ports/workflow-runtime.port.js';
import { PrismaService } from '../../persistence/prisma.service.js';
import { parseRequest } from '../../platform/http/validation/zod-validation.pipe.js';
import { cursorPage, cursorWhere } from '../../persistence/queries/cursor-page.js';
import { ClosingLockHelper } from '../../platform/transactions/closing-lock.helper.js';
import {
  lockPersonWrites,
  lockEmploymentPopulationWrites,
} from '../../platform/transactions/transaction-lock.helper.js';
import { AuditHelper } from '../audit/public.js';
import { assertPersonnelScope } from './personnel-scope.js';
import { recordPersonnelReads } from './personnel-read-audit.js';
import { CapabilityHelper } from './capability.helper.js';
import { assertNoConflictingRecords, planningInOtherUnits } from './employment-records.js';
import {
  INBOX_NOTIFICATIONS_PORT,
  requestWaiting,
  type InboxNotificationsPort,
} from '../../application/ports/inbox-notifications.port.js';

export type TermInput = ReturnType<typeof CreateEmploymentTermSchema.parse>;
// Leave, assignment coverage and time accounts read these boundaries as UTC dates.
function calendarDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value);
  if (date.getTime() % 86_400_000 !== 0)
    throw new BadRequestException('Employment dates must be calendar dates (UTC midnight).');
  return date;
}
/** Employment end dates are inclusive; terms end on the first day they no longer apply. */
function dayAfter(date: Date | null): Date | null {
  return date && new Date(date.getTime() + 86_400_000);
}
function dateOnly(date: Date | null | undefined): string {
  return date?.toISOString().slice(0, 10) ?? '';
}
export function termData(input: TermInput, recordsTime: boolean) {
  if (new Set(input.workingDays).size !== input.workingDays.length)
    throw new BadRequestException('Working days must be distinct ISO weekdays.');
  const dayFraction = input.policyReferences.timeAccountTargetProration === 'UTC_DAY_FRACTION';
  const bound = (value: string | null | undefined) =>
    dayFraction ? (value ? new Date(value) : null) : calendarDate(value);
  return {
    ...input,
    effectiveFrom: bound(input.effectiveFrom) as Date,
    effectiveTo: bound(input.effectiveTo),
    recordsTime: input.recordsTime ?? recordsTime,
    policyReferences: input.policyReferences as Prisma.InputJsonValue,
  };
}
function termDto(term: Prisma.EmploymentTermGetPayload<object>) {
  return {
    ...term,
    effectiveFrom: term.effectiveFrom?.toISOString() ?? null,
    effectiveTo: term.effectiveTo?.toISOString() ?? null,
    weeklyHours: term.weeklyHours?.toNumber() ?? null,
    dailyTargetHours: term.dailyTargetHours?.toNumber() ?? null,
  };
}
/** What a term refers to, so that screens need no lists they may not be allowed to read. */
const termNames = {
  organizationUnit: { select: { name: true } },
  supervisor: { select: { firstName: true, lastName: true } },
  workTimeModel: { select: { name: true } },
  employmentGroup: { select: { name: true, version: true } },
  holidayCalendar: { select: { name: true, version: true } },
} satisfies Prisma.EmploymentTermInclude;
function namedTermDto(
  row: Prisma.EmploymentTermGetPayload<{ include: typeof termNames }>,
): ReturnType<typeof termDto> & Record<`${keyof typeof termNames}Name`, string | null> {
  const { organizationUnit, supervisor, workTimeModel, employmentGroup, holidayCalendar, ...term } =
    row;
  const versioned = (entry?: { name: string; version: number }) =>
    entry ? `${entry.name} (${entry.version})` : null;
  return {
    ...termDto(term),
    organizationUnitName: organizationUnit?.name ?? null,
    supervisorName: supervisor ? `${supervisor.firstName} ${supervisor.lastName}` : null,
    workTimeModelName: workTimeModel?.name ?? null,
    employmentGroupName: versioned(employmentGroup),
    holidayCalendarName: versioned(holidayCalendar),
  };
}
function assignmentDto<T extends EmploymentAssignment>(assignment: T) {
  return {
    ...assignment,
    employmentStartDate: assignment.employmentStartDate?.toISOString() ?? null,
    employmentEndDate: assignment.employmentEndDate?.toISOString() ?? null,
    openingBalanceHours: assignment.openingBalanceHours?.toNumber() ?? null,
    openingLeaveDays: assignment.openingLeaveDays?.toNumber() ?? null,
    createdAt: assignment.createdAt.toISOString(),
    updatedAt: assignment.updatedAt.toISOString(),
  };
}

@Injectable()
export class EmploymentManagementService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(CapabilityHelper) private readonly capabilities: CapabilityHelper,
    @Inject(AuditHelper) private readonly audit: AuditHelper,
    @Inject(ClosingLockHelper) private readonly closingLocks: ClosingLockHelper,
    @Inject(ABSENCE_DAYS_PORT) private readonly absenceDays: AbsenceDaysPort,
    @Inject(WORKFLOW_RUNTIME_PORT) private readonly workflows: WorkflowRuntimePort,
    @Inject(INBOX_NOTIFICATIONS_PORT) private readonly notifications: InboxNotificationsPort,
  ) {}

  async list(actorId: string, query: unknown) {
    const input = parseRequest(AssignmentQuerySchema, query);
    const personId = input.personId ?? actorId;
    await assertPersonnelScope(this.prisma, actorId, 'personnel.read', personId);
    const at = input.at ? new Date(input.at) : null;
    const rows = await this.prisma.employmentAssignment.findMany({
      where: {
        personId,
        ...cursorWhere('createdAt', input.cursor),
        ...(at
          ? {
              terms: {
                some: {
                  AND: [
                    { OR: [{ effectiveFrom: null }, { effectiveFrom: { lte: at } }] },
                    { OR: [{ effectiveTo: null }, { effectiveTo: { gt: at } }] },
                  ],
                },
              },
            }
          : {}),
      },
      include: {
        terms: { include: termNames, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: 2 },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: input.limit + 1,
    });
    await recordPersonnelReads(this.prisma, this.audit, actorId, [personId], 'employment');
    return cursorPage(
      rows,
      input.limit,
      'createdAt',
      (r) => r.createdAt,
      (r) => {
        const terms = cursorPage(r.terms, 1, 'createdAt', (t) => t.createdAt, namedTermDto);
        return {
          ...assignmentDto(r),
          terms: terms.items,
          termsNextCursor: terms.nextCursor,
        };
      },
    );
  }

  async terms(actorId: string, assignmentId: string, query: unknown) {
    const input = parseRequest(CursorQuerySchema, query);
    const assignment = await this.prisma.employmentAssignment.findUnique({
      where: { id: assignmentId },
      select: { personId: true },
    });
    if (!assignment) throw new NotFoundException('Appointment not found.');
    await assertPersonnelScope(this.prisma, actorId, 'personnel.read', assignment.personId);
    const rows = await this.prisma.employmentTerm.findMany({
      where: { assignmentId, ...cursorWhere('createdAt', input.cursor) },
      include: termNames,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: input.limit + 1,
    });
    await recordPersonnelReads(
      this.prisma,
      this.audit,
      actorId,
      [assignment.personId],
      'employment',
    );
    return cursorPage(rows, input.limit, 'createdAt', (r) => r.createdAt, namedTermDto);
  }

  async create(actorId: string, payload: unknown) {
    const input = parseRequest(CreateEmploymentAssignmentSchema, payload);
    const term = termData(input.term, true);
    const employmentStartDate = calendarDate(input.employmentStartDate);
    const employmentEndDate = calendarDate(input.employmentEndDate);
    if (employmentStartDate && employmentEndDate && employmentStartDate > employmentEndDate)
      throw new BadRequestException('The appointment ends before it starts.');
    // A day of the appointment without a term would stop the monthly closing for everyone.
    if (term.effectiveFrom.getTime() !== employmentStartDate?.getTime())
      throw new BadRequestException(
        'The appointment and its first term have to start on the same day.',
      );
    assertTermEnd(term, employmentEndDate);
    return this.prisma.$transaction(async (tx) => {
      await this.assertManageable(tx, actorId, input.personId, [term.organizationUnitId]);
      await this.lockPopulation(tx, actorId, input.personId, {
        organizationUnitIds: [term.organizationUnitId],
        from: term.effectiveFrom,
        to: term.effectiveTo,
      });
      await lockPersonWrites(tx, [input.personId]);
      await this.assertManageable(tx, actorId, input.personId, [term.organizationUnitId]);
      await validateReferences(tx, term);
      const assignment = await tx.employmentAssignment.create({
        data: {
          personId: input.personId,
          sourceSystem: input.sourceSystem,
          externalAppointmentId: input.externalAppointmentId,
          label: input.label,
          employmentStartDate,
          employmentEndDate,
          openingBalanceHours: input.openingBalanceHours,
          openingLeaveYear: input.openingLeaveYear,
          openingLeaveDays: input.openingLeaveDays,
          terms: { create: term },
        },
      });
      await syncPersonEndDate(tx, input.personId);
      await this.audit.appendAudit(
        {
          actorId,
          action: 'EMPLOYMENT_ASSIGNMENT_CREATED',
          entityType: 'EmploymentAssignment',
          entityId: assignment.id,
          after: { personId: input.personId, organizationUnitId: term.organizationUnitId },
        },
        tx,
      );
      return assignmentDto(assignment);
    });
  }

  async appendTerm(actorId: string, assignmentId: string, payload: unknown) {
    const input = parseRequest(CreateEmploymentTermSchema, payload);
    if (new Date(input.effectiveFrom) < new Date())
      throw new BadRequestException(
        'New terms must start in the future; historical terms are retained.',
      );
    return this.prisma.$transaction(async (tx) => {
      const { personId } = await findAssignment(tx, assignmentId);
      const [planned] = await termsNewestFirst(tx, assignmentId, 1);
      // The unit that loses the appointment counts like the one that gets it.
      const units = [input.organizationUnitId, ...(planned ? [planned.organizationUnitId] : [])];
      await this.assertManageable(tx, actorId, personId, units);
      const term = termData(input, planned?.recordsTime ?? true);
      const routing = await this.prepareTerm(tx, actorId, personId, planned, term);
      await lockPersonWrites(tx, [personId]);
      await this.assertManageable(tx, actorId, personId, units);
      return this.writeTerm(tx, actorId, assignmentId, planned, term, routing);
    });
  }

  /**
   * Closing check and approver routing for a new term. Both take locks that have to come before
   * the person lock, so bulk writers call this for everyone first.
   */
  async prepareTerm(
    tx: Prisma.TransactionClient,
    actorId: string,
    personId: string,
    planned: EmploymentTerm | undefined,
    term: ReturnType<typeof termData>,
  ) {
    await this.lockPopulation(tx, actorId, personId, {
      organizationUnitIds: [
        term.organizationUnitId,
        ...(planned ? [planned.organizationUnitId] : []),
      ],
      from: term.effectiveFrom,
      to: term.effectiveTo,
    });
    return this.routeToNewSupervisor(tx, personId, planned, term);
  }

  /** Appends a prepared term. The caller holds the population and person locks. */
  async writeTerm(
    tx: Prisma.TransactionClient,
    actorId: string,
    assignmentId: string,
    planned: EmploymentTerm | undefined,
    term: ReturnType<typeof termData>,
    routing: Awaited<ReturnType<EmploymentManagementService['prepareTerm']>>,
  ) {
    const { calendar } = await validateReferences(tx, term);
    const [assignment, [last]] = await Promise.all([
      findAssignment(tx, assignmentId),
      termsNewestFirst(tx, assignmentId, 1),
    ]);
    if (!last || last.id !== planned?.id) throw employmentChanged();
    assertFollows(last, term.effectiveFrom);
    assertTermEnd(term, assignment.employmentEndDate);
    await assertNoConflictingRecords(tx, assignmentId, term.effectiveFrom, 'TERM');
    if (last.effectiveTo?.getTime() !== term.effectiveFrom.getTime())
      await tx.employmentTerm.update({
        where: { id: last.id },
        data: { effectiveTo: term.effectiveFrom },
      });
    const created = await tx.employmentTerm.create({ data: { ...term, assignmentId } });
    const review = await this.moveLaterRecords(tx, actorId, last, created, calendar);
    if (routing) await this.reassignLeaveRequests(tx, actorId, created, routing);
    // Rights given for the old post do not end with it; somebody has to decide about them.
    const grants =
      last.organizationUnitId === created.organizationUnitId
        ? []
        : await rightsBeyondSelf(tx, assignment.personId, term.effectiveFrom);
    await this.audit.appendAudit(
      {
        actorId,
        action: 'EMPLOYMENT_TERM_APPENDED',
        entityType: 'EmploymentAssignment',
        entityId: assignmentId,
        after: {
          termId: created.id,
          effectiveFrom: term.effectiveFrom.toISOString(),
          ...(grants.length
            ? {
                activeGrants: grants.map(({ id, capability, scope }) => ({
                  id,
                  capability,
                  scope,
                })),
              }
            : {}),
        },
      },
      tx,
    );
    return { ...termDto(created), review: [...review, ...grants.map(grantReviewItem)] };
  }

  /** Sets, moves or removes the last day; the last term always ends with the appointment. */
  async changeEndDate(actorId: string, assignmentId: string, payload: unknown) {
    const input = parseRequest(ChangeEmploymentEndDateSchema, payload);
    const employmentEndDate = calendarDate(input.employmentEndDate);
    return this.prisma.$transaction(async (tx) => {
      const initial = await findAssignment(tx, assignmentId);
      await this.assertManageable(tx, actorId, initial.personId, []);
      const planned = endDatePlan(
        initial,
        await termsNewestFirst(tx, assignmentId),
        employmentEndDate,
      );
      await this.assertManageable(tx, actorId, initial.personId, planned.organizationUnitIds);
      await this.lockPopulation(tx, actorId, initial.personId, planned);
      await lockPersonWrites(tx, [initial.personId]);
      const assignment = await findAssignment(tx, assignmentId);
      if (assignment.updatedAt.getTime() !== Date.parse(input.expectedUpdatedAt))
        throw employmentChanged();
      const plan = endDatePlan(
        assignment,
        await termsNewestFirst(tx, assignmentId),
        employmentEndDate,
      );
      if (!isDeepStrictEqual(plan, planned)) throw employmentChanged();
      await this.assertManageable(tx, actorId, assignment.personId, plan.organizationUnitIds);
      return this.writeEndDate(tx, actorId, assignment, plan, employmentEndDate, input.reason);
    });
  }

  /** Corrects what an appointment brought along, while no month of it has been closed. */
  async setOpeningValues(actorId: string, assignmentId: string, payload: unknown) {
    const { reason, expectedUpdatedAt, ...values } = parseRequest(SetOpeningValuesSchema, payload);
    return this.prisma.$transaction(async (tx) => {
      const { personId } = await findAssignment(tx, assignmentId);
      await this.assertManageable(tx, actorId, personId, []);
      // Keeps a month from being closed while the values it rests on change.
      await lockEmploymentPopulationWrites(tx);
      await lockPersonWrites(tx, [personId]);
      const assignment = await findAssignment(tx, assignmentId);
      const units = (await termsNewestFirst(tx, assignmentId)).map(
        (term) => term.organizationUnitId,
      );
      await this.assertManageable(tx, actorId, personId, units);
      if (assignment.updatedAt.getTime() !== Date.parse(expectedUpdatedAt))
        throw employmentChanged();
      await assertNoMonthClosed(tx, assignment, units);
      const updated = await tx.employmentAssignment.update({
        where: { id: assignmentId },
        data: values,
      });
      await this.audit.appendAudit(
        {
          actorId,
          action: 'EMPLOYMENT_OPENING_VALUES_CHANGED',
          entityType: 'EmploymentAssignment',
          entityId: assignmentId,
          before: {
            openingBalanceHours: assignment.openingBalanceHours?.toNumber() ?? null,
            openingLeaveYear: assignment.openingLeaveYear,
            openingLeaveDays: assignment.openingLeaveDays?.toNumber() ?? null,
          },
          after: values,
          reason,
        },
        tx,
      );
      return assignmentDto(updated);
    });
  }

  /**
   * Terms are append-only, except that recording can be switched off for a running one: otherwise
   * someone exempt would hold up every closing until the next term. Switching it on takes a new term.
   */
  async exemptFromRecording(actorId: string, termId: string, payload: unknown) {
    const { reason } = parseRequest(ExemptTermFromRecordingSchema, payload);
    return this.prisma.$transaction(async (tx) => {
      const term = await tx.employmentTerm.findUnique({ where: { id: termId } });
      if (!term) throw new NotFoundException('Employment term not found.');
      const { personId } = await findAssignment(tx, term.assignmentId);
      await this.assertManageable(tx, actorId, personId, [term.organizationUnitId]);
      // Keeps a month from being closed with the accounts this makes obsolete.
      await lockEmploymentPopulationWrites(tx);
      await lockPersonWrites(tx, [personId]);
      await this.assertManageable(tx, actorId, personId, [term.organizationUnitId]);
      if (term.effectiveTo && term.effectiveTo <= new Date())
        throw new BadRequestException('This term has ended. Past terms are retained as they are.');
      await assertNotInClosedMonth(tx, term);
      const updated = await tx.employmentTerm.update({
        where: { id: termId },
        data: { recordsTime: false },
      });
      await this.audit.appendAudit(
        {
          actorId,
          action: 'EMPLOYMENT_TERM_EXEMPTED_FROM_RECORDING',
          entityType: 'EmploymentTerm',
          entityId: termId,
          before: { recordsTime: term.recordsTime },
          after: { recordsTime: false },
          reason,
        },
        tx,
      );
      return termDto(updated);
    });
  }

  /**
   * Gives an appointment its last day for a bulk writer that holds the population and person
   * locks, with the same closing and record checks as changeEndDate.
   */
  async endAppointment(
    tx: Prisma.TransactionClient,
    actorId: string,
    assignmentId: string,
    employmentEndDate: Date,
    reason: string,
  ) {
    const assignment = await findAssignment(tx, assignmentId);
    const plan = endDatePlan(
      assignment,
      await termsNewestFirst(tx, assignmentId),
      employmentEndDate,
    );
    await this.lockPopulation(tx, actorId, assignment.personId, plan);
    return this.writeEndDate(tx, actorId, assignment, plan, employmentEndDate, reason);
  }

  private async writeEndDate(
    tx: Prisma.TransactionClient,
    actorId: string,
    assignment: EmploymentAssignment,
    plan: ReturnType<typeof endDatePlan>,
    employmentEndDate: Date | null,
    reason: string,
  ) {
    const assignmentId = assignment.id;
    const endExclusive = dayAfter(employmentEndDate);
    if (endExclusive) await assertNoConflictingRecords(tx, assignmentId, endExclusive, 'END_DATE');
    if (plan.removed.length)
      await tx.employmentTerm.deleteMany({
        where: { assignmentId, id: { in: plan.removed.map((term) => term.id) } },
      });
    await tx.employmentTerm.update({
      where: { id: plan.last.id },
      data: { effectiveTo: endExclusive },
    });
    const updated = await tx.employmentAssignment.update({
      where: { id: assignmentId },
      data: { employmentEndDate },
    });
    await syncPersonEndDate(tx, assignment.personId);
    await this.audit.appendAudit(
      {
        actorId,
        action: 'EMPLOYMENT_END_DATE_CHANGED',
        entityType: 'EmploymentAssignment',
        entityId: assignmentId,
        before: {
          employmentEndDate: assignment.employmentEndDate?.toISOString() ?? null,
          lastTermId: plan.last.id,
          lastTermEffectiveTo: plan.last.effectiveTo?.toISOString() ?? null,
          // These terms never apply any more, so the entry keeps their full content.
          removedTerms: plan.removed.map((term) => ({
            ...termDto(term),
            createdAt: term.createdAt.toISOString(),
          })),
        },
        after: { employmentEndDate: employmentEndDate?.toISOString() ?? null },
        reason,
      },
      tx,
    );
    return assignmentDto(updated);
  }

  private async assertManageable(
    tx: Prisma.TransactionClient,
    actorId: string,
    personId: string,
    organizationUnitIds: string[],
  ) {
    if (personId === actorId)
      throw new ForbiddenException({
        code: 'OWN_EMPLOYMENT_CHANGE',
        message: 'You cannot change your own contract data. Ask another authorized person.',
      });
    await assertPersonnelScope(tx, actorId, 'personnel.manage', personId);
    for (const organizationUnitId of new Set(organizationUnitIds))
      await this.capabilities.assert(actorId, 'personnel.manage', { organizationUnitId }, tx);
  }

  /** `to` is exclusive; null means without end. An empty interval changes no population. */
  private async lockPopulation(
    tx: Prisma.TransactionClient,
    actorId: string,
    personId: string,
    change: { organizationUnitIds: string[]; from: Date | null; to: Date | null },
  ) {
    const { from } = change;
    const to = change.to ? new Date(change.to.getTime() - 1) : new Date('9999-12-31T00:00:00Z');
    if (from && from <= to)
      await this.closingLocks.assertClosingPeriodsUnlockedForRangesInTransaction(
        [...new Set(change.organizationUnitIds)].map((organizationUnitId) => ({
          actorId,
          entityType: 'Person',
          entityId: personId,
          attemptedAction: 'EMPLOYMENT_CONFIGURED',
          organizationUnitId,
          from,
          to,
        })),
        tx,
      );
    await lockEmploymentPopulationWrites(tx);
  }

  /** Who decides leave under the new term; null when the change does not affect approvals. */
  private async routeToNewSupervisor(
    tx: Prisma.TransactionClient,
    personId: string,
    previous: EmploymentTerm | undefined,
    term: ReturnType<typeof termData>,
  ) {
    if (
      previous?.supervisorId === term.supervisorId &&
      previous.organizationUnitId === term.organizationUnitId
    )
      return null;
    const { approverId, dueAt, delegationTrail } = await this.workflows.buildWorkflowAssignment(
      {
        type: WorkflowType.LEAVE_REQUEST,
        requesterId: personId,
        requesterOrganizationUnitId: term.organizationUnitId,
        preferredApproverId: term.supervisorId ?? undefined,
      },
      tx,
    );
    return approverId ? { approverId, dueAt, delegationTrail } : null;
  }

  private async moveLaterRecords(
    tx: Prisma.TransactionClient,
    actorId: string,
    previous: EmploymentTerm,
    term: EmploymentTerm,
    holidayCalendar: { holidayDates: string[]; region: string | null },
  ): Promise<EmploymentReviewItem[]> {
    const from = term.effectiveFrom as Date;
    const sameDays =
      previous.holidayCalendarId === term.holidayCalendarId &&
      isDeepStrictEqual([...previous.workingDays].sort(), [...term.workingDays].sort());
    const recounted = sameDays
      ? []
      : await this.absenceDays.recount(tx, {
          actorId,
          assignmentId: term.assignmentId,
          from,
          workingDays: term.workingDays,
          holidayCalendar,
        });
    const planning =
      previous.organizationUnitId === term.organizationUnitId
        ? []
        : await planningInOtherUnits(tx, term.assignmentId, from, term.organizationUnitId);
    return [
      ...recounted.map(({ id, startDate, endDate, previousDays, days }) => ({
        kind: 'ABSENCE' as const,
        id,
        from: startDate.toISOString(),
        to: endDate.toISOString(),
        reason: 'LEAVE_DAYS_CHANGED' as const,
        previousDays,
        days,
      })),
      ...planning,
    ];
  }

  /**
   * Leave requests that are still open and lie under the new term go to the approver of that term,
   * also requests to take back days of approved leave.
   */
  private async reassignLeaveRequests(
    tx: Prisma.TransactionClient,
    actorId: string,
    term: EmploymentTerm,
    routing: { approverId: string; dueAt: Date | null; delegationTrail: string[] },
  ) {
    const absences = await tx.absence.findMany({
      where: {
        assignmentId: term.assignmentId,
        status: { in: [AbsenceStatus.REQUESTED, AbsenceStatus.APPROVED] },
        // Parental leave is decided by HR, not by the supervisor of the term.
        type: { not: AbsenceType.PARENTAL },
        startDate: { gte: term.effectiveFrom as Date },
      },
      select: { id: true },
    });
    if (!absences.length) return;
    const requests = await tx.workflowInstance.findMany({
      where: {
        assignmentId: term.assignmentId,
        type: WorkflowType.LEAVE_REQUEST,
        // Escalated requests already left the supervisor and stay where they are.
        status: WorkflowStatus.PENDING,
        entityType: 'Absence',
        entityId: { in: absences.map((absence) => absence.id) },
      },
      select: { id: true, approverId: true },
    });
    for (const request of requests) {
      if (request.approverId === routing.approverId) continue;
      const { count } = await tx.workflowInstance.updateMany({
        where: {
          id: request.id,
          status: WorkflowStatus.PENDING,
          approverId: request.approverId,
        },
        data: routing,
      });
      if (!count) throw employmentChanged();
      await this.audit.appendAudit(
        {
          actorId,
          action: 'WORKFLOW_REASSIGNED',
          entityType: 'WorkflowInstance',
          entityId: request.id,
          before: { approverId: request.approverId },
          after: { approverId: routing.approverId, termId: term.id },
        },
        tx,
      );
      await this.notifications.append(
        tx,
        requestWaiting({ id: request.id, approverId: routing.approverId, updatedAt: new Date() }),
      );
    }
  }
}

/** Months touching these days whose numbers are fixed: approved, or exported before. */
async function closedMonths(
  tx: Prisma.TransactionClient,
  organizationUnitIds: string[],
  from: Date | null,
  to: Date | null,
) {
  const periods = await tx.closingPeriod.findMany({
    where: {
      OR: [{ organizationUnitId: null }, { organizationUnitId: { in: organizationUnitIds } }],
      periodEnd: { gte: from ?? undefined },
      periodStart: { lte: to ?? undefined },
    },
    select: {
      status: true,
      periodStart: true,
      periodEnd: true,
      exportRuns: { select: { id: true }, take: 1 },
    },
  });
  // A correction round puts an exported month back into review; its file stays out there.
  return periods.filter(
    (period) =>
      period.status === ClosingStatus.CLOSED ||
      period.status === ClosingStatus.EXPORTED ||
      period.exportRuns.length > 0,
  );
}

/** A closed month that has an account for this term keeps it, and so does the payroll file. */
async function assertNotInClosedMonth(tx: Prisma.TransactionClient, term: EmploymentTerm) {
  const closed = await closedMonths(
    tx,
    [term.organizationUnitId],
    term.effectiveFrom,
    term.effectiveTo,
  );
  if (!closed.length) return;
  const accounts = await tx.timeAccount.findMany({
    where: {
      assignmentId: term.assignmentId,
      periodEnd: { gte: term.effectiveFrom ?? undefined },
      periodStart: { lt: term.effectiveTo ?? undefined },
    },
    select: { periodStart: true, periodEnd: true },
  });
  const recorded = accounts.some((account) =>
    closed.some(
      (month) => month.periodStart <= account.periodEnd && month.periodEnd >= account.periodStart,
    ),
  );
  if (recorded)
    throw new ConflictException({
      code: 'TERM_RECORDED_IN_CLOSED_MONTH',
      message:
        'A closed month already has a time account for this term. Add a new term without time recording instead.',
    });
}

/** A month that was approved or exported keeps the values it was closed with. */
async function assertNoMonthClosed(
  tx: Prisma.TransactionClient,
  assignment: EmploymentAssignment,
  organizationUnitIds: string[],
) {
  const { employmentStartDate, employmentEndDate } = assignment;
  const closed = await closedMonths(
    tx,
    organizationUnitIds,
    employmentStartDate,
    employmentEndDate,
  );
  if (closed.length)
    throw new ConflictException({
      code: 'OPENING_VALUES_LOCKED',
      message:
        'A month of this appointment has already been closed. Correct the balance with a leave adjustment or a post-close correction instead.',
    });
}

/** Grants of this person for other people's data that still apply on the given day. */
function rightsBeyondSelf(tx: Prisma.TransactionClient, personId: string, from: Date) {
  return tx.capabilityGrant.findMany({
    where: {
      granteeId: personId,
      scope: { not: 'SELF' },
      revokedAt: null,
      OR: [{ activeTo: null }, { activeTo: { gt: from } }],
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
}

function grantReviewItem(grant: Prisma.CapabilityGrantGetPayload<object>): EmploymentReviewItem {
  return {
    kind: 'CAPABILITY_GRANT',
    id: grant.id,
    from: grant.activeFrom.toISOString(),
    to: grant.activeTo?.toISOString() ?? null,
    reason: 'ACTIVE_GRANT',
    previousDays: null,
    days: null,
    capability: grant.capability as HrCapability,
    scope: grant.scope as CapabilityScope,
  };
}

async function findAssignment(tx: Prisma.TransactionClient, id: string) {
  const assignment = await tx.employmentAssignment.findUnique({ where: { id } });
  if (!assignment) throw new NotFoundException('Appointment not found.');
  return assignment;
}

function termsNewestFirst(tx: Prisma.TransactionClient, assignmentId: string, take?: number) {
  return tx.employmentTerm.findMany({
    where: { assignmentId },
    orderBy: [{ effectiveFrom: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }],
    take,
  });
}

function employmentChanged() {
  return new ConflictException({
    code: 'EMPLOYMENT_CHANGED',
    message: 'This appointment changed in the meantime. Reload it and try again.',
    retryable: true,
  });
}

/** A new term starts inside or right after the last one. */
function assertFollows(last: EmploymentTerm, from: Date) {
  if (last.effectiveFrom && last.effectiveFrom >= from)
    throw new ConflictException({
      code: 'TERM_NOT_LAST',
      message: `A term already starts on ${dateOnly(last.effectiveFrom)}. New terms have to start after it.`,
    });
  if (last.effectiveTo && last.effectiveTo < from)
    throw new ConflictException({
      code: 'TERM_GAP',
      message: `No term covers the days from ${dateOnly(last.effectiveTo)} until ${dateOnly(from)}. Let the new term start on ${dateOnly(last.effectiveTo)}, or extend the appointment first.`,
    });
}

/** Terms cover an appointment without a gap, so the last one ends exactly with it. */
function assertTermEnd(term: { effectiveTo: Date | null }, employmentEndDate: Date | null) {
  const endExclusive = dayAfter(employmentEndDate);
  if (term.effectiveTo?.getTime() === endExclusive?.getTime()) return;
  throw new BadRequestException(
    endExclusive
      ? `The appointment ends on ${dateOnly(employmentEndDate)}, so the end of the term (the first day it no longer applies) has to be ${dateOnly(endExclusive)}. To extend the appointment, change its end date first.`
      : 'The appointment has no end date, so the term cannot have one either. For a temporary change, enter the term that follows it as well; to end the appointment, set its end date.',
  );
}

/** Which term becomes the last one, which never start, and the days that gain or lose coverage. */
function endDatePlan(
  assignment: EmploymentAssignment,
  terms: EmploymentTerm[],
  employmentEndDate: Date | null,
) {
  const endExclusive = dayAfter(employmentEndDate);
  const starts = (term: EmploymentTerm) =>
    !endExclusive || !term.effectiveFrom || term.effectiveFrom < endExclusive;
  const last = terms.find(starts);
  if (
    !last ||
    (employmentEndDate &&
      assignment.employmentStartDate &&
      employmentEndDate < assignment.employmentStartDate)
  )
    throw new BadRequestException('The end date lies before the start of the appointment.');
  const removed = terms.filter((term) => !starts(term));
  const newest = terms[0] ?? last;
  const time = (date: Date | null) => date?.getTime() ?? Infinity;
  const covered = Math.min(time(dayAfter(assignment.employmentEndDate)), time(newest.effectiveTo));
  const date = (value: number) => (value === Infinity ? null : new Date(value));
  return {
    last,
    removed,
    organizationUnitIds: [...new Set([last, ...removed].map((term) => term.organizationUnitId))],
    from: date(Math.min(covered, time(endExclusive))),
    to: date(Math.max(covered, time(endExclusive))),
  };
}

/** Approval routing reads the person's date: the last day of the last appointment. */
async function syncPersonEndDate(tx: Prisma.TransactionClient, personId: string) {
  const appointments = await tx.employmentAssignment.findMany({
    where: { personId },
    select: { employmentEndDate: true },
  });
  const ends = appointments.map((appointment) => appointment.employmentEndDate?.getTime() ?? null);
  const employmentEndDate = ends.includes(null)
    ? null
    : new Date(Math.max(...ends.map((end) => end ?? 0)));
  await tx.person.update({ where: { id: personId }, data: { employmentEndDate } });
}

async function validateReferences(tx: Prisma.TransactionClient, term: ReturnType<typeof termData>) {
  const [unit, group, calendar, supervisor, model] = await Promise.all([
    tx.organizationUnit.findUnique({
      where: { id: term.organizationUnitId },
      select: { id: true },
    }),
    tx.employmentGroup.findUnique({ where: { id: term.employmentGroupId }, select: { id: true } }),
    tx.holidayCalendar.findUnique({
      where: { id: term.holidayCalendarId },
      select: { holidayDates: true, region: true },
    }),
    term.supervisorId
      ? tx.person.findUnique({ where: { id: term.supervisorId }, select: { id: true } })
      : true,
    term.workTimeModelId
      ? tx.workTimeModel.findUnique({ where: { id: term.workTimeModelId }, select: { id: true } })
      : true,
  ]);
  if (!unit || !group || !calendar || !supervisor || !model)
    throw new BadRequestException('An appointment configuration reference does not exist.');
  return { calendar };
}
