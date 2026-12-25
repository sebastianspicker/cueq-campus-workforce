/** Performs one fully transaction-local absence creation in its established serial order. */
import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  type Absence,
  AbsenceStatus,
  AbsenceType,
  type Prisma,
  Role,
  WorkflowType,
} from '@cueq/database';
import type { CreateAbsence } from '@cueq/contracts';
import { currentPeople } from '../../application/authorization/effective-unit.js';
import {
  requestWaiting,
  type InboxNotificationsPort,
} from '../../application/ports/inbox-notifications.port.js';
import { lockPersonWrites } from '../../platform/transactions/transaction-lock.helper.js';
import type {
  WorkflowAssignmentRequest,
  WorkflowAssignment,
} from '../../application/ports/workflow-runtime.port.js';
import type { AssignmentHelper, ResolvedEmployment } from '../people/public.js';
import { addDays, berlinMidnight } from '../attendance/public.js';
import { removeAbsenceDays } from './absence-cancel.writer.js';
import { countAppointmentDays, coveredSegments, isoDay } from './absence-days.service.js';

/** Time off that sickness replaces: certified sick days do not count as leave (BUrlG §9). */
const CUT_BY_SICKNESS: AbsenceType[] = [
  AbsenceType.ANNUAL_LEAVE,
  AbsenceType.COMP_TIME,
  AbsenceType.FLEX_DAY,
];

/** A shift worker can fall ill on a day that is no working day of the appointment. */
async function hasPlannedOrBookedWork(
  tx: Prisma.TransactionClient,
  assignmentId: string,
  startDate: string,
  endDate: string,
): Promise<boolean> {
  const start = berlinMidnight(startDate);
  const end = berlinMidnight(addDays(endDate, 1));
  const shift = await tx.shiftAssignment.findFirst({
    where: { assignmentId, shift: { startTime: { lt: end }, endTime: { gt: start } } },
    select: { id: true },
  });
  if (shift) return true;
  const booking = await tx.booking.findFirst({
    where: { assignmentId, startTime: { gte: start, lt: end } },
    select: { id: true },
  });
  return Boolean(booking);
}

type AuditWriter = {
  appendAudit: (
    input: {
      actorId: string;
      action: string;
      entityType: string;
      entityId: string;
      before?: Prisma.JsonValue;
      after?: Prisma.JsonValue;
      reason?: string;
    },
    tx: Prisma.TransactionClient,
  ) => Promise<unknown>;
};

type WorkflowAssignmentBuilder = {
  buildWorkflowAssignment: (
    input: WorkflowAssignmentRequest,
    tx: Prisma.TransactionClient,
  ) => Promise<WorkflowAssignment>;
};

type AbsenceRow = {
  actorId: string;
  personId: string;
  assignmentId: string;
  type: AbsenceType;
  status: AbsenceStatus;
  note?: string;
  start: Date;
  end: Date;
  days: number;
  auditHelper: AuditWriter;
};

/** Writes the absence of one appointment; null when another absence already takes those days. */
async function writeRow(tx: Prisma.TransactionClient, row: AbsenceRow): Promise<Absence | null> {
  const { actorId, start, end, auditHelper } = row;
  const cuttable = row.type === AbsenceType.SICK ? CUT_BY_SICKNESS : [];
  const overlapping = {
    personId: row.personId,
    assignmentId: row.assignmentId,
    status: { in: [AbsenceStatus.REQUESTED, AbsenceStatus.APPROVED] },
    startDate: { lte: end },
    endDate: { gte: start },
  };
  const blocking = await tx.absence.findFirst({
    where: { ...overlapping, ...(cuttable.length ? { type: { notIn: cuttable } } : {}) },
  });
  if (blocking) return null;
  const replaced = cuttable.length
    ? await tx.absence.findMany({ where: { ...overlapping, type: { in: cuttable } } })
    : [];
  for (const leave of replaced) {
    await removeAbsenceDays(tx, {
      actorId,
      absence: leave,
      from: start,
      to: end,
      note: `days replaced by sickness from ${isoDay(start)} to ${isoDay(end)}`,
      auditHelper,
    });
  }

  const absence = await tx.absence.create({
    data: {
      personId: row.personId,
      assignmentId: row.assignmentId,
      type: row.type,
      startDate: start,
      endDate: end,
      days: row.days,
      status: row.status,
      note: row.note,
    },
  });
  await auditHelper.appendAudit(
    {
      actorId,
      action: row.status === AbsenceStatus.REQUESTED ? 'ABSENCE_REQUESTED' : 'ABSENCE_RECORDED',
      entityType: 'Absence',
      entityId: absence.id,
      after: {
        personId: absence.personId,
        assignmentId: absence.assignmentId,
        type: absence.type,
        startDate: absence.startDate.toISOString(),
        endDate: absence.endDate.toISOString(),
        status: absence.status,
      },
    },
    tx,
  );
  return absence;
}

type DaysLock = (
  tx: Prisma.TransactionClient,
  organizationUnitId: string,
  from: Date,
  to: Date,
) => Promise<void>;

/** An entry that was written for one appointment, and who supervises it. */
type SicknessEntry = {
  absenceId: string;
  supervisorId: string | null;
  organizationUnitId: string;
};

type Segment = Awaited<ReturnType<typeof coveredSegments>>[number];

/** Segments that follow each other without a day in between, as one stretch each. */
function stretches(segments: Segment[]): Array<[Segment, ...Segment[]]> {
  const result: Array<[Segment, ...Segment[]]> = [];
  for (const segment of segments) {
    const last = result.at(-1);
    const end = last?.at(-1)?.to;
    if (last && end && segment.from.getTime() <= end.getTime() + 86_400_000) last.push(segment);
    else result.push([segment]);
  }
  return result;
}

/**
 * Incapacity for work is not limited to one appointment, so each running one gets its entry, for
 * the days it has terms for.
 */
async function recordForOtherAppointments(
  tx: Prisma.TransactionClient,
  row: Omit<AbsenceRow, 'assignmentId' | 'start' | 'end' | 'days'>,
  sickness: { assignmentId: string; start: Date; end: Date; assertDaysUnlocked: DaysLock },
): Promise<SicknessEntry[]> {
  const { start, end } = sickness;
  const others = await tx.employmentAssignment.findMany({
    where: {
      personId: row.personId,
      id: { not: sickness.assignmentId },
      terms: { some: {} },
      AND: [
        { OR: [{ employmentStartDate: null }, { employmentStartDate: { lte: end } }] },
        { OR: [{ employmentEndDate: null }, { employmentEndDate: { gte: start } }] },
      ],
    },
    select: { id: true, employmentStartDate: true, employmentEndDate: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  const entries: SicknessEntry[] = [];
  for (const { id, employmentStartDate, employmentEndDate } of others) {
    const first = employmentStartDate && employmentStartDate > start ? employmentStartDate : start;
    const last = employmentEndDate && employmentEndDate < end ? employmentEndDate : end;
    for (const segments of stretches(await coveredSegments(tx, id, first, last))) {
      const [{ from, term, organizationUnitId }] = segments;
      const to = segments.reduce((end, segment) => (segment.to > end ? segment.to : end), from);
      const days = await countAppointmentDays(tx, id, from, to);
      if (days <= 0 && !(await hasPlannedOrBookedWork(tx, id, isoDay(from), isoDay(to)))) continue;
      for (const segment of segments) {
        await sickness.assertDaysUnlocked(tx, segment.organizationUnitId, segment.from, segment.to);
      }
      const absence = await writeRow(tx, {
        ...row,
        assignmentId: id,
        start: from,
        end: to,
        days,
      });
      if (absence) {
        entries.push({
          absenceId: absence.id,
          supervisorId: term.supervisorId,
          organizationUnitId,
        });
      }
    }
  }
  return entries;
}

/** Parental leave is granted by HR, everything else by the supervisor. */
export function approverFor(type: AbsenceType, supervisorId: string | null) {
  return type === AbsenceType.PARENTAL
    ? { hrOnly: true }
    : { preferredApproverId: supervisorId ?? undefined };
}

/**
 * Tells those who have to plan around a sickness: for each entry the supervisor, else the leads of
 * the unit, and HR; one notice per person. It carries no note and no diagnosis.
 */
async function announceSickness(
  tx: Prisma.TransactionClient,
  notifications: InboxNotificationsPort,
  personId: string,
  entries: [SicknessEntry, ...SicknessEntry[]],
) {
  // Each recipient gets the entry they may open: that of the appointment they supervise.
  const recipients = new Map<string, string>();
  const tell = (people: Array<{ id: string }>, absenceId: string) => {
    for (const { id } of people) {
      if (id !== personId && !recipients.has(id)) recipients.set(id, absenceId);
    }
  };
  const [reported, ...others] = entries;
  const leadsOf = async ({ supervisorId, organizationUnitId }: SicknessEntry) => {
    const supervisor = supervisorId ? await currentPeople(tx, { ids: [supervisorId] }) : [];
    return supervisor.length
      ? supervisor
      : currentPeople(tx, { roles: [Role.TEAM_LEAD], organizationUnitId });
  };
  tell(await leadsOf(reported), reported.absenceId);
  tell(await currentPeople(tx, { roles: [Role.HR] }), reported.absenceId);
  for (const entry of others) tell(await leadsOf(entry), entry.absenceId);
  await notifications.append(
    tx,
    [...recipients].map(([recipientId, absenceId]) => ({
      recipientId,
      resourceType: 'Absence',
      resourceId: absenceId,
      messageCode: 'SICKNESS_REPORTED',
      dedupeKey: `sickness:${absenceId}`,
    })),
  );
}

export async function writeAbsenceCreation(
  tx: Prisma.TransactionClient,
  input: {
    actorId: string;
    parsed: CreateAbsence;
    resolved: ResolvedEmployment;
    start: Date;
    end: Date;
    endExclusive: Date;
    daySpan: number;
    status: AbsenceStatus;
    requiresApproval: boolean;
    assignmentHelper: Pick<AssignmentHelper, 'assertUnchanged'>;
    assertClosingUnlocked: (tx: Prisma.TransactionClient) => Promise<void>;
    /** Left out where only the named appointment may change, as in a post-close correction. */
    assertDaysUnlocked?: DaysLock;
    workflowRuntimeService: WorkflowAssignmentBuilder;
    auditHelper: AuditWriter;
    notifications: InboxNotificationsPort;
  },
): Promise<Absence> {
  const {
    actorId,
    parsed,
    resolved,
    start,
    end,
    endExclusive,
    daySpan,
    status,
    requiresApproval,
    assignmentHelper,
    assertClosingUnlocked,
    workflowRuntimeService,
    auditHelper,
    notifications,
  } = input;
  await assertClosingUnlocked(tx);
  const assignment = requiresApproval
    ? await workflowRuntimeService.buildWorkflowAssignment(
        {
          type: WorkflowType.LEAVE_REQUEST,
          requesterId: parsed.personId,
          requesterOrganizationUnitId: resolved.organizationUnitId,
          ...approverFor(parsed.type, resolved.supervisorId),
        },
        tx,
      )
    : undefined;
  await lockPersonWrites(tx, [parsed.personId]);
  const current = await assignmentHelper.assertUnchanged(tx, resolved, start, endExclusive);

  if (
    daySpan <= 0 &&
    !(
      parsed.type === AbsenceType.SICK &&
      (await hasPlannedOrBookedWork(tx, current.assignment.id, parsed.startDate, parsed.endDate))
    )
  ) {
    throw new BadRequestException('Absence range has no applicable working days.');
  }

  const row = {
    actorId,
    personId: parsed.personId,
    type: parsed.type as AbsenceType,
    status,
    note: parsed.note,
    auditHelper,
  };
  const absence = await writeRow(tx, {
    ...row,
    assignmentId: current.assignment.id,
    start,
    end,
    days: daySpan,
  });
  if (!absence) throw new ConflictException('Absence overlaps with an existing absence.');

  if (assignment) {
    const workflow = await tx.workflowInstance.create({
      data: {
        type: WorkflowType.LEAVE_REQUEST,
        status: assignment.status,
        requesterId: parsed.personId,
        subjectPersonId: parsed.personId,
        assignmentId: current.assignment.id,
        approverId: assignment.approverId,
        entityType: 'Absence',
        entityId: absence.id,
        // The private note stays on the absence; the approver only reads what was written for them.
        reason: parsed.approverReason,
        requestPayload: {
          assignmentId: current.assignment.id,
          type: parsed.type,
          startDate: parsed.startDate,
          endDate: parsed.endDate,
        },
        submittedAt: assignment.submittedAt,
        dueAt: assignment.dueAt,
        escalationLevel: assignment.escalationLevel,
        delegationTrail: assignment.delegationTrail,
      },
    });
    await auditHelper.appendAudit(
      {
        actorId,
        action: 'WORKFLOW_CREATED',
        entityType: 'WorkflowInstance',
        entityId: workflow.id,
        after: {
          type: workflow.type,
          status: workflow.status,
          approverId: workflow.approverId,
          entityType: workflow.entityType,
          entityId: workflow.entityId,
          dueAt: workflow.dueAt?.toISOString() ?? null,
          traversedApprovers: assignment.traversedApprovers,
        },
      },
      tx,
    );
    await notifications.append(tx, requestWaiting(workflow));
  }

  const others =
    parsed.type === AbsenceType.SICK && input.assertDaysUnlocked
      ? await recordForOtherAppointments(tx, row, {
          assignmentId: current.assignment.id,
          start,
          end,
          assertDaysUnlocked: input.assertDaysUnlocked,
        })
      : [];
  if (actorId === parsed.personId && parsed.type === AbsenceType.SICK) {
    const reported = {
      absenceId: absence.id,
      supervisorId: resolved.supervisorId,
      organizationUnitId: resolved.organizationUnitId,
    };
    await announceSickness(tx, notifications, parsed.personId, [reported, ...others]);
  }

  return absence;
}
