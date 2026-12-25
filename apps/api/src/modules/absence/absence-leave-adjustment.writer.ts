/** Performs one transaction-local leave adjustment with locking, appointment recheck, and audit. */
import { BadRequestException } from '@nestjs/common';
import type { Prisma } from '@cueq/database';
import type { CreateLeaveAdjustment } from '@cueq/contracts';
import { lockPersonWrites } from '../../platform/transactions/transaction-lock.helper.js';
import type { AssignmentHelper } from '../people/public.js';

type AuditWriter = {
  appendAudit: (
    input: {
      actorId: string;
      action: string;
      entityType: string;
      entityId: string;
      after?: Prisma.JsonValue;
      reason?: string;
    },
    tx: Prisma.TransactionClient,
  ) => Promise<unknown>;
};

export function assertOverlapsYear(
  assignment: { employmentStartDate: Date | null; employmentEndDate: Date | null },
  year: number,
): void {
  const { employmentStartDate: hired, employmentEndDate: left } = assignment;
  if ((hired && hired.getUTCFullYear() > year) || (left && left.getUTCFullYear() < year)) {
    throw new BadRequestException('Appointment does not overlap the adjustment year.');
  }
}

export async function writeLeaveAdjustment(
  tx: Prisma.TransactionClient,
  input: {
    actorId: string;
    parsed: CreateLeaveAdjustment & { assignmentId: string };
    assignmentHelper: Pick<AssignmentHelper, 'selectAssignment'>;
    auditHelper: AuditWriter;
  },
) {
  const { actorId, parsed, assignmentHelper, auditHelper } = input;
  await lockPersonWrites(tx, [parsed.personId]);
  const current = await assignmentHelper.selectAssignment(parsed.personId, parsed.assignmentId, tx);
  assertOverlapsYear(current, parsed.year);

  const adjustment = await tx.leaveAdjustment.create({
    data: {
      personId: parsed.personId,
      assignmentId: current.id,
      year: parsed.year,
      deltaDays: parsed.deltaDays,
      reason: parsed.reason,
      createdBy: actorId,
    },
  });
  await auditHelper.appendAudit(
    {
      actorId,
      action: 'LEAVE_ADJUSTMENT_CREATED',
      entityType: 'LeaveAdjustment',
      entityId: adjustment.id,
      after: {
        personId: adjustment.personId,
        assignmentId: adjustment.assignmentId,
        year: adjustment.year,
        deltaDays: Number(adjustment.deltaDays),
      },
      reason: adjustment.reason,
    },
    tx,
  );
  return adjustment;
}
