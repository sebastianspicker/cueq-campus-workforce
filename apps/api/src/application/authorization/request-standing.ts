/**
 * Who may decide a request without holding it in an approver role: the supervisor named in the
 * appointment, and whoever held it until it escalated.
 */
import { WORKFLOW_APPROVER_ROLES } from '@cueq/contracts';
import {
  WorkflowStatus,
  WorkflowType,
  type Prisma,
  type Role,
  type WorkflowInstance,
} from '@cueq/database';
import { currentStaffWhere } from './current-staff.js';

type SupervisedRequest = Pick<WorkflowInstance, 'type' | 'assignmentId'>;

/** Audit actions that move a request to another approver. */
export const HANDOVER_ACTIONS = ['WORKFLOW_DELEGATED', 'WORKFLOW_ESCALATED', 'WORKFLOW_REASSIGNED'];

/** Checks the explicit approver-role matrix for one workflow type. */
export function isRoleAllowedForType(role: Role, type: WorkflowType): boolean {
  return (WORKFLOW_APPROVER_ROLES[type] as readonly string[]).includes(role);
}

/** Leave, booking corrections and overtime of their reports need no approver role. */
export function supervisorDecides(type: WorkflowType): boolean {
  return (
    type === WorkflowType.LEAVE_REQUEST ||
    type === WorkflowType.BOOKING_CORRECTION ||
    type === WorkflowType.OVERTIME_APPROVAL
  );
}

/**
 * Says for each request whether its appointment names the person as supervisor and they still work
 * here. An ended term counts: a late correction goes to whoever supervised at the time.
 */
export async function supervisedBy(
  db: Pick<Prisma.TransactionClient, 'employmentTerm'>,
  personId: string,
  requests: SupervisedRequest[],
): Promise<(request: SupervisedRequest) => boolean> {
  const ids = requests.flatMap((request) =>
    request.assignmentId && supervisorDecides(request.type) ? [request.assignmentId] : [],
  );
  if (!ids.length) return () => false;
  const terms = await db.employmentTerm.findMany({
    where: {
      assignmentId: { in: ids },
      supervisorId: personId,
      supervisor: currentStaffWhere(),
    },
    select: { assignmentId: true },
  });
  const supervised = new Set(terms.map((term) => term.assignmentId));
  return ({ type, assignmentId }) =>
    supervisorDecides(type) && assignmentId !== null && supervised.has(assignmentId);
}

type Handover = { action: string; before: unknown; after: unknown };
const approverIn = (state: unknown): unknown => Reflect.get(Object(state), 'approverId');

/**
 * Whether escalation was what last took the request from this person. Somebody who got it back and
 * then handed it on has given it up. The hand-overs come oldest first.
 */
export function takenByEscalation(handovers: Handover[], personId: string): boolean {
  const lost = handovers.filter(
    ({ before, after }) => approverIn(before) === personId && approverIn(after) !== personId,
  );
  return lost.at(-1)?.action === 'WORKFLOW_ESCALATED';
}

/**
 * Open escalated requests that escalation took from this person and that they could decide if they
 * still held them, by role or as the named supervisor.
 */
export async function decidableAfterEscalation(
  db: Pick<Prisma.TransactionClient, 'workflowInstance' | 'auditEntry' | 'employmentTerm'>,
  actor: { id: string; role: Role },
  where: Prisma.WorkflowInstanceWhereInput = {},
): Promise<Set<string>> {
  const heldBefore = await db.workflowInstance.findMany({
    where: {
      ...where,
      status: WorkflowStatus.ESCALATED,
      delegationTrail: { array_contains: [actor.id] },
      OR: [{ approverId: null }, { approverId: { not: actor.id } }],
    },
    select: { id: true, type: true, assignmentId: true },
  });
  if (!heldBefore.length) return new Set();
  const handovers = await db.auditEntry.findMany({
    where: {
      entityType: 'WorkflowInstance',
      entityId: { in: heldBefore.map(({ id }) => id) },
      action: { in: HANDOVER_ACTIONS },
    },
    select: { entityId: true, action: true, before: true, after: true },
    orderBy: [{ timestamp: 'asc' }, { id: 'asc' }],
  });
  const taken = heldBefore.filter(({ id }) =>
    takenByEscalation(
      handovers.filter((entry) => entry.entityId === id),
      actor.id,
    ),
  );
  const withoutRole = taken.filter(({ type }) => !isRoleAllowedForType(actor.role, type));
  const supervises = await supervisedBy(db, actor.id, withoutRole);
  return new Set(
    taken
      .filter((request) => isRoleAllowedForType(actor.role, request.type) || supervises(request))
      .map(({ id }) => id),
  );
}
