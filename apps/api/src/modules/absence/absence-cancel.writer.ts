/** Removes days from an absence: the one way it is cancelled, shortened or split. */
import { BadRequestException } from '@nestjs/common';
import {
  type Absence,
  AbsenceStatus,
  AbsenceType,
  Prisma,
  WorkflowStatus,
  WorkflowType,
  type WorkflowInstance,
} from '@cueq/database';
import { AbsenceChangeRequestPayloadSchema } from '@cueq/contracts';
import { addDays, countAppointmentDays, isoDay } from './absence-days.service.js';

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

export const OPEN_WORKFLOW_STATUSES: WorkflowStatus[] = [
  WorkflowStatus.SUBMITTED,
  WorkflowStatus.PENDING,
  WorkflowStatus.ESCALATED,
];

export const isChangeRequest = (workflow: { requestPayload: unknown }): boolean =>
  AbsenceChangeRequestPayloadSchema.safeParse(workflow.requestPayload).success;

/** The days of `from`..`to` that lie inside the absence, or null if there are none. */
export function clipToAbsence(
  absence: { startDate: Date; endDate: Date },
  from: Date = absence.startDate,
  to: Date = absence.endDate,
): { from: Date; to: Date } | null {
  const start = from > absence.startDate ? from : absence.startDate;
  const end = to < absence.endDate ? to : absence.endDate;
  return start <= end ? { from: start, to: end } : null;
}

/** Without HR only days that have not begun can be taken back. */
export function mayStillBeWithdrawn(
  absence: { startDate: Date },
  from: Date,
  today: string,
): boolean {
  return isoDay(from) >= today && (isoDay(absence.startDate) > today || from > absence.startDate);
}

/** What is left of an absence once the days of `cut` are gone: nothing, one part, or two. */
async function remainingParts(
  tx: Prisma.TransactionClient,
  absence: Absence,
  cut: { from: Date; to: Date },
) {
  const candidates = [
    ...(cut.from > absence.startDate
      ? [{ startDate: absence.startDate, endDate: addDays(cut.from, -1) }]
      : []),
    ...(cut.to < absence.endDate
      ? [{ startDate: addDays(cut.to, 1), endDate: absence.endDate }]
      : []),
  ];
  const parts: Array<{ startDate: Date; endDate: Date; days: number }> = [];
  for (const part of candidates) {
    const days = await countAppointmentDays(tx, absence.assignmentId, part.startDate, part.endDate);
    // A weekend left over from leave is nothing; a sick weekend can still matter for shifts.
    if (days > 0 || absence.type === AbsenceType.SICK) parts.push({ ...part, days });
  }
  return parts;
}

/** The original workflow records the change; a split-off part gets its own copy. */
async function updateWorkflows(
  tx: Prisma.TransactionClient,
  absenceId: string,
  change: {
    first: { startDate: Date; endDate: Date } | undefined;
    added: Absence | null;
    note: string;
  },
) {
  const { first, added, note } = change;
  const workflows = await tx.workflowInstance.findMany({
    where: {
      type: WorkflowType.LEAVE_REQUEST,
      entityType: 'Absence',
      entityId: absenceId,
      status: { in: [...OPEN_WORKFLOW_STATUSES, WorkflowStatus.APPROVED] },
    },
  });
  for (const workflow of workflows) {
    const open = OPEN_WORKFLOW_STATUSES.includes(workflow.status);
    if (isChangeRequest(workflow)) {
      // It asked about dates that no longer exist; the employee can ask again.
      if (open) await closeWorkflow(tx, workflow, 'absence changed');
    } else if (!first) {
      await closeWorkflow(tx, workflow, note);
    } else {
      await tx.workflowInstance.update({
        where: { id: workflow.id },
        data: {
          requestPayload: payloadFor(workflow, first),
          ...(open ? {} : { decisionReason: appendNote(workflow.decisionReason, note) }),
        },
      });
      if (added) await copyWorkflow(tx, workflow, added);
    }
  }
}

function auditSplitOff(
  auditHelper: AuditWriter,
  tx: Prisma.TransactionClient,
  input: { actorId: string; splitFrom: string; added: Absence; reason?: string },
) {
  const { actorId, splitFrom, added, reason } = input;
  return auditHelper.appendAudit(
    {
      actorId,
      action: 'ABSENCE_SPLIT_OFF',
      entityType: 'Absence',
      entityId: added.id,
      after: {
        splitFrom,
        status: added.status,
        startDate: isoDay(added.startDate),
        endDate: isoDay(added.endDate),
      },
      reason,
    },
    tx,
  );
}

/**
 * Takes the days `from`..`to` out of an absence. The remaining parts keep its status and approval.
 * The caller holds the person lock and has checked the closing lock for the removed days.
 */
export async function removeAbsenceDays(
  tx: Prisma.TransactionClient,
  input: {
    actorId: string;
    absence: Absence;
    from: Date;
    to: Date;
    /** Stored on the original workflow; names who changed the absence. */
    note: string;
    reason?: string;
    auditHelper: AuditWriter;
  },
): Promise<Absence> {
  const { actorId, absence, note, reason, auditHelper } = input;
  const cut = clipToAbsence(absence, input.from, input.to);
  if (!cut) throw new BadRequestException('Choose days that belong to this absence.');

  const [first, second] = await remainingParts(tx, absence, cut);

  const updated = await tx.absence.update({
    where: { id: absence.id },
    data: first ?? { status: AbsenceStatus.CANCELLED },
  });
  const added = second
    ? await tx.absence.create({
        data: {
          personId: absence.personId,
          assignmentId: absence.assignmentId,
          type: absence.type,
          status: absence.status,
          note: absence.note,
          ...second,
        },
      })
    : null;

  await updateWorkflows(tx, absence.id, { first, added, note });

  await auditHelper.appendAudit(
    {
      actorId,
      action: first ? 'ABSENCE_CHANGED' : 'ABSENCE_CANCELLED',
      entityType: 'Absence',
      entityId: absence.id,
      before: {
        status: absence.status,
        startDate: isoDay(absence.startDate),
        endDate: isoDay(absence.endDate),
      },
      after: {
        status: updated.status,
        startDate: isoDay(updated.startDate),
        endDate: isoDay(updated.endDate),
        removedFrom: isoDay(cut.from),
        removedTo: isoDay(cut.to),
        [first ? 'changedBy' : 'cancelledBy']: actorId,
        ...(added ? { splitOffAbsenceId: added.id } : {}),
      },
      reason,
    },
    tx,
  );
  if (added)
    await auditSplitOff(auditHelper, tx, { actorId, splitFrom: absence.id, added, reason });
  return updated;
}

const appendNote = (existing: string | null, note: string) =>
  existing ? `${existing}; ${note}` : note;

function closeWorkflow(tx: Prisma.TransactionClient, workflow: WorkflowInstance, note: string) {
  return tx.workflowInstance.update({
    where: { id: workflow.id },
    data: {
      status: WorkflowStatus.CANCELLED,
      decisionReason: appendNote(workflow.decisionReason, note),
      decidedAt: workflow.decidedAt ?? new Date(),
    },
  });
}

function payloadFor(workflow: WorkflowInstance, part: { startDate: Date; endDate: Date }) {
  return {
    ...(workflow.requestPayload as Prisma.JsonObject | null),
    startDate: isoDay(part.startDate),
    endDate: isoDay(part.endDate),
  };
}

/** The split-off part keeps the approval, or the pending request, of the original. */
function copyWorkflow(tx: Prisma.TransactionClient, workflow: WorkflowInstance, added: Absence) {
  const { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, ...data } = workflow;
  return tx.workflowInstance.create({
    data: {
      ...data,
      entityId: added.id,
      requestPayload: payloadFor(workflow, added),
      delegationTrail: data.delegationTrail ?? Prisma.JsonNull,
    },
  });
}
