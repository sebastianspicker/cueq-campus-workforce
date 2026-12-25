/** Approved overtime requests and the time account their hours belong to. */
import { WorkflowStatus, WorkflowType, type Prisma } from '@cueq/database';
import { OvertimeApprovalPayloadSchema } from '@cueq/contracts';

/**
 * The account that holds this instant takes the hours: the last moment of the requested period.
 * Accounts end at a last full second (23:59:59), so a period up to midnight is cut before that.
 */
export const overtimeInstant = (periodEnd: string | Date) =>
  new Date(new Date(periodEnd).getTime() - 1001);

const OPEN_WORKFLOW_STATUSES = [
  WorkflowStatus.SUBMITTED,
  WorkflowStatus.PENDING,
  WorkflowStatus.ESCALATED,
];

/**
 * The accounts an undecided request would add hours to. Requests are filed against the appointment;
 * earlier versions filed them against the account.
 */
export async function accountsWithOpenOvertime(
  tx: Pick<Prisma.TransactionClient, 'workflowInstance'>,
  accounts: Array<{ id: string; assignmentId: string; periodStart: Date; periodEnd: Date }>,
): Promise<Set<string>> {
  if (!accounts.length) return new Set();
  const requests = await tx.workflowInstance.findMany({
    where: {
      type: WorkflowType.OVERTIME_APPROVAL,
      status: { in: OPEN_WORKFLOW_STATUSES },
      OR: [
        { entityType: 'TimeAccount', entityId: { in: accounts.map(({ id }) => id) } },
        {
          entityType: 'EmploymentAssignment',
          entityId: { in: accounts.map(({ assignmentId }) => assignmentId) },
        },
      ],
    },
    select: { entityId: true, requestPayload: true },
  });
  const waiting = accounts.filter((account) =>
    requests.some(({ entityId, requestPayload }) => {
      if (entityId === account.id) return true;
      const request = OvertimeApprovalPayloadSchema.safeParse(requestPayload);
      if (entityId !== account.assignmentId || !request.success) return false;
      const at = overtimeInstant(request.data.periodEnd);
      return at >= account.periodStart && at < account.periodEnd;
    }),
  );
  return new Set(waiting.map(({ id }) => id));
}

/**
 * Requests are filed against the appointment, often before its account exists. Returns those
 * approved ones, to be added to an account when it is created.
 */
export async function approvedOvertime(
  tx: Pick<Prisma.TransactionClient, 'workflowInstance'>,
  assignmentIds: string[],
) {
  const requests = await tx.workflowInstance.findMany({
    where: {
      type: WorkflowType.OVERTIME_APPROVAL,
      status: WorkflowStatus.APPROVED,
      entityType: 'EmploymentAssignment',
      entityId: { in: assignmentIds },
    },
    select: { entityId: true, requestPayload: true },
  });
  const parsed = requests.flatMap(({ entityId, requestPayload }) => {
    const request = OvertimeApprovalPayloadSchema.safeParse(requestPayload);
    return request.success
      ? [{ assignmentId: entityId, at: overtimeInstant(request.data.periodEnd), ...request.data }]
      : [];
  });
  return (assignmentId: string, from: Date, to: Date) =>
    parsed
      .filter((item) => item.assignmentId === assignmentId && item.at >= from && item.at < to)
      .reduce((sum, item) => sum + item.overtimeHours, 0);
}
