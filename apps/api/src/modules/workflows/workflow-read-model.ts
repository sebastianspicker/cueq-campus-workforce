/**
 * Adds what an approver needs to decide to a page of workflows: names, the facts of the request
 * and its stations so far. Every kind of record is read once per page.
 */
import { WorkflowStatus, WorkflowType, type WorkflowInstance } from '@cueq/database';
import {
  AbsenceChangeRequestPayloadSchema,
  BookingCorrectionPayloadSchema,
  BookingRequestPayloadSchema,
  LeaveRequestPayloadSchema,
  MissingBookingPayloadSchema,
  OvertimeApprovalPayloadSchema,
  ShiftSwapRequestSchema,
  type WorkflowFacts,
  type WorkflowHistoryStep,
} from '@cueq/contracts';
import { HANDOVER_ACTIONS } from '../../application/authorization/request-standing.js';
import type { PrismaService } from '../../persistence/prisma.service.js';
import { isWorkflowFinal } from './workflow-state.js';

export type WorkflowReadStore = Pick<
  PrismaService,
  | 'workflowInstance'
  | 'person'
  | 'auditEntry'
  | 'absence'
  | 'booking'
  | 'timeType'
  | 'shift'
  | 'closingPeriod'
  | 'employmentTerm'
>;

const DECISIONS = ['WORKFLOW_DECIDED', 'WORKFLOW_CANCELLED'];

type AuditRow = {
  entityId: string;
  action: string;
  actorId: string;
  timestamp: Date;
  before: unknown;
  after: unknown;
};

type Step = Omit<WorkflowHistoryStep, 'personName'>;

const approverIn = (state: unknown) =>
  (state as { approverId?: string | null } | null)?.approverId ?? null;

/** A substitute rule shows as a hand-over, without saying why the approver has one. */
function wentToSubstitute(entry: AuditRow): boolean {
  const chain = (entry.after as { traversedApprovers?: string[] } | null)?.traversedApprovers;
  return (chain?.length ?? 0) > 1;
}

function stationsOf(workflow: WorkflowInstance, entries: AuditRow[]): Step[] {
  const steps: Step[] = [
    {
      step: 'SUBMITTED',
      at: (workflow.submittedAt ?? workflow.createdAt).toISOString(),
      personId: workflow.requesterId,
    },
  ];
  for (const entry of entries) {
    const at = entry.timestamp.toISOString();
    if (entry.action === 'WORKFLOW_CREATED') {
      if (wentToSubstitute(entry)) {
        steps.push({ step: 'HANDED_OVER', at, personId: approverIn(entry.after) });
      }
    } else if (HANDOVER_ACTIONS.includes(entry.action)) {
      const personId = approverIn(entry.after);
      // An escalation that found nobody else has not handed anything over.
      if (personId && personId !== approverIn(entry.before)) {
        steps.push({ step: 'HANDED_OVER', at, personId });
      }
    } else {
      const status = (entry.after as { status?: string } | null)?.status;
      if (status === 'APPROVED' || status === 'REJECTED' || status === 'CANCELLED') {
        steps.push({ step: status, at, personId: entry.actorId });
      }
    }
  }
  // Requests that were closed along with their absence have no decision entry of their own.
  const { status } = workflow;
  if (isWorkflowFinal(status) && !steps.some((entry) => entry.step === status)) {
    steps.push({
      step: status as 'APPROVED' | 'REJECTED' | 'CANCELLED',
      at: (workflow.decidedAt ?? workflow.updatedAt).toISOString(),
      personId: null,
    });
  }
  return steps;
}

const entityIds = (workflows: WorkflowInstance[], type: WorkflowType) =>
  workflows.filter((workflow) => workflow.type === type).map((workflow) => workflow.entityId);

async function byId<T extends { id: string }>(
  ids: string[],
  load: (ids: string[]) => Promise<T[]>,
) {
  const unique = [...new Set(ids)];
  return new Map((unique.length ? await load(unique) : []).map((row) => [row.id, row]));
}

async function loadRecords(db: WorkflowReadStore, workflows: WorkflowInstance[]) {
  const corrections = workflows.flatMap((workflow) => {
    if (workflow.type !== WorkflowType.BOOKING_CORRECTION) return [];
    const parsed = BookingRequestPayloadSchema.safeParse(workflow.requestPayload);
    return parsed.success ? [parsed.data] : [];
  });
  const overtimeAssignments = [
    ...new Set(
      workflows
        .filter((workflow) => workflow.type === WorkflowType.OVERTIME_APPROVAL)
        .flatMap((workflow) => workflow.assignmentId ?? []),
    ),
  ];
  const absences = await byId(entityIds(workflows, WorkflowType.LEAVE_REQUEST), (ids) =>
    db.absence.findMany({ where: { id: { in: ids } }, select: { id: true, days: true } }),
  );
  const bookings = await byId(entityIds(workflows, WorkflowType.BOOKING_CORRECTION), (ids) =>
    db.booking.findMany({
      where: { id: { in: ids } },
      select: { id: true, startTime: true, endTime: true, timeTypeId: true },
    }),
  );
  const timeTypes = await byId(
    [
      ...corrections.flatMap((correction) => correction.timeTypeId ?? []),
      ...[...bookings.values()].map((booking) => booking.timeTypeId),
    ],
    (ids) => db.timeType.findMany({ where: { id: { in: ids } }, select: { id: true, code: true } }),
  );
  const shifts = await byId(entityIds(workflows, WorkflowType.SHIFT_SWAP), (ids) =>
    db.shift.findMany({
      where: { id: { in: ids } },
      select: { id: true, startTime: true, endTime: true, shiftType: true },
    }),
  );
  const periods = await byId(entityIds(workflows, WorkflowType.POST_CLOSE_CORRECTION), (ids) =>
    db.closingPeriod.findMany({
      where: { id: { in: ids } },
      select: {
        id: true,
        periodStart: true,
        periodEnd: true,
        organizationUnit: { select: { name: true } },
      },
    }),
  );
  const approvedOvertime = overtimeAssignments.length
    ? await db.workflowInstance.findMany({
        where: {
          type: WorkflowType.OVERTIME_APPROVAL,
          status: WorkflowStatus.APPROVED,
          assignmentId: { in: overtimeAssignments },
        },
        select: { id: true, assignmentId: true, requestPayload: true },
      })
    : [];
  return { absences, bookings, timeTypes, shifts, periods, approvedOvertime };
}

type Records = Awaited<ReturnType<typeof loadRecords>>;
type Names = Map<string, string>;

function leaveFacts(workflow: WorkflowInstance, records: Records): WorkflowFacts | null {
  const leave = LeaveRequestPayloadSchema.safeParse(workflow.requestPayload);
  if (!leave.success) return null;
  const change = AbsenceChangeRequestPayloadSchema.safeParse(workflow.requestPayload);
  const stored = records.absences.get(workflow.entityId);
  return {
    type: 'LEAVE_REQUEST',
    absenceType: leave.data.type,
    startDate: leave.data.startDate,
    endDate: leave.data.endDate,
    // A change request is about the days taken back, not about the whole absence.
    days: change.success ? (leave.data.removeDays ?? null) : stored ? Number(stored.days) : null,
    takesDaysBack: change.success
      ? { from: change.data.removeFrom, to: change.data.removeTo }
      : null,
  };
}

function correctionFacts(workflow: WorkflowInstance, records: Records): WorkflowFacts | null {
  const code = (id: string | undefined) => (id ? (records.timeTypes.get(id)?.code ?? null) : null);
  const missing = MissingBookingPayloadSchema.safeParse(workflow.requestPayload);
  if (missing.success) {
    const { startTime, endTime, timeTypeId } = missing.data;
    return {
      type: 'BOOKING_CORRECTION',
      before: null,
      after: { startTime, endTime, timeTypeCode: code(timeTypeId) },
    };
  }
  const parsed = BookingCorrectionPayloadSchema.safeParse(workflow.requestPayload);
  if (!parsed.success) return null;
  const correction = parsed.data;
  const booking = records.bookings.get(workflow.entityId);
  // Once approved the booking shows the new times, so the old ones are kept with the request.
  const before =
    correction.previous ??
    (booking && !isWorkflowFinal(workflow.status)
      ? {
          startTime: booking.startTime.toISOString(),
          endTime: booking.endTime?.toISOString() ?? null,
          timeTypeId: booking.timeTypeId,
        }
      : null);
  return {
    type: 'BOOKING_CORRECTION',
    before: before && {
      startTime: before.startTime,
      endTime: before.endTime,
      timeTypeCode: code(before.timeTypeId),
    },
    after: before && {
      startTime: correction.startTime ?? before.startTime,
      endTime: correction.endTime ?? before.endTime,
      timeTypeCode: code(correction.timeTypeId ?? before.timeTypeId),
    },
  };
}

function swapFacts(
  workflow: WorkflowInstance,
  records: Records,
  names: Names,
): WorkflowFacts | null {
  const swap = ShiftSwapRequestSchema.safeParse(workflow.requestPayload);
  if (!swap.success) return null;
  const shift = records.shifts.get(workflow.entityId);
  const person = (id: string) => ({ id, name: names.get(id) ?? null });
  return {
    type: 'SHIFT_SWAP',
    shift: shift
      ? {
          startTime: shift.startTime.toISOString(),
          endTime: shift.endTime.toISOString(),
          shiftType: shift.shiftType,
        }
      : null,
    from: person(swap.data.fromPersonId),
    to: person(swap.data.toPersonId),
  };
}

function overtimeFacts(workflow: WorkflowInstance, records: Records): WorkflowFacts | null {
  const request = OvertimeApprovalPayloadSchema.safeParse(workflow.requestPayload);
  if (!request.success) return null;
  const { periodStart, periodEnd, overtimeHours } = request.data;
  const approved = records.approvedOvertime.reduce((sum, other) => {
    if (other.id === workflow.id || other.assignmentId !== workflow.assignmentId) return sum;
    const earlier = OvertimeApprovalPayloadSchema.safeParse(other.requestPayload);
    return earlier.success &&
      Date.parse(earlier.data.periodStart) < Date.parse(periodEnd) &&
      Date.parse(earlier.data.periodEnd) > Date.parse(periodStart)
      ? sum + earlier.data.overtimeHours
      : sum;
  }, 0);
  return {
    type: 'OVERTIME_APPROVAL',
    periodStart,
    periodEnd,
    hours: overtimeHours,
    approvedHours: Number(approved.toFixed(2)),
  };
}

function factsOf(workflow: WorkflowInstance, records: Records, names: Names): WorkflowFacts | null {
  switch (workflow.type) {
    case WorkflowType.LEAVE_REQUEST:
      return leaveFacts(workflow, records);
    case WorkflowType.BOOKING_CORRECTION:
      return correctionFacts(workflow, records);
    case WorkflowType.SHIFT_SWAP:
      return swapFacts(workflow, records, names);
    case WorkflowType.OVERTIME_APPROVAL:
      return overtimeFacts(workflow, records);
    case WorkflowType.POST_CLOSE_CORRECTION: {
      const period = records.periods.get(workflow.entityId);
      return {
        type: 'POST_CLOSE_CORRECTION',
        periodStart: period?.periodStart.toISOString() ?? null,
        periodEnd: period?.periodEnd.toISOString() ?? null,
        organizationUnitName: period?.organizationUnit?.name ?? null,
      };
    }
  }
}

export async function describeWorkflows(db: WorkflowReadStore, workflows: WorkflowInstance[]) {
  if (!workflows.length) return [];
  const entries: AuditRow[] = await db.auditEntry.findMany({
    where: {
      entityType: 'WorkflowInstance',
      entityId: { in: workflows.map((workflow) => workflow.id) },
      action: { in: ['WORKFLOW_CREATED', ...HANDOVER_ACTIONS, ...DECISIONS] },
    },
    select: {
      entityId: true,
      action: true,
      actorId: true,
      timestamp: true,
      before: true,
      after: true,
    },
    orderBy: [{ timestamp: 'asc' }, { id: 'asc' }],
  });
  const stations = workflows.map((workflow) =>
    stationsOf(
      workflow,
      entries.filter((entry) => entry.entityId === workflow.id),
    ),
  );
  const personIds = workflows.flatMap((workflow, index) => {
    const swap = workflow.requestPayload as { fromPersonId?: string; toPersonId?: string } | null;
    return [
      workflow.requesterId,
      workflow.subjectPersonId,
      workflow.approverId,
      swap?.fromPersonId,
      swap?.toPersonId,
      ...(stations[index] ?? []).map((step) => step.personId),
    ].filter((id): id is string => Boolean(id));
  });
  const people = await db.person.findMany({
    where: { id: { in: [...new Set(personIds)] } },
    select: { id: true, firstName: true, lastName: true, role: true },
  });
  const names: Names = new Map(
    people.map((person) => [person.id, `${person.firstName} ${person.lastName}`]),
  );
  const roles = new Map(people.map((person) => [person.id, person.role]));
  const nameOf = (id: string | null) => (id ? (names.get(id) ?? null) : null);
  const records = await loadRecords(db, workflows);

  return workflows.map((workflow, index) => ({
    workflow,
    requesterName: nameOf(workflow.requesterId),
    subjectName: nameOf(workflow.subjectPersonId),
    approverName: nameOf(workflow.approverId),
    approverRole: (workflow.approverId && roles.get(workflow.approverId)) || null,
    facts: factsOf(workflow, records, names),
    history: (stations[index] ?? []).map((step) => ({
      ...step,
      personName: nameOf(step.personId),
    })),
  }));
}
