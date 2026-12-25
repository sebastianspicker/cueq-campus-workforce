/** Collects what gives one actor a say in one request. */
import type { Prisma, WorkflowInstance } from '@cueq/database';
import {
  decidableAfterEscalation,
  isRoleAllowedForType,
  supervisedBy,
} from '../../application/authorization/request-standing.js';
import { loadTakeOver, type WorkflowStanding } from './workflow-action-visibility.js';
import type { WorkflowActor } from './workflow-contracts.js';

export async function loadStanding(
  db: Pick<
    Prisma.TransactionClient,
    'person' | 'employmentTerm' | 'auditEntry' | 'workflowInstance'
  >,
  workflow: WorkflowInstance,
  actor: WorkflowActor,
): Promise<WorkflowStanding> {
  const takeOver = await loadTakeOver(db, workflow, actor);
  const supervises =
    workflow.approverId === actor.id &&
    !isRoleAllowedForType(actor.role, workflow.type) &&
    (await supervisedBy(db, actor.id, [workflow]))(workflow);
  const heldBefore =
    workflow.status === 'ESCALATED' &&
    workflow.approverId !== actor.id &&
    Array.isArray(workflow.delegationTrail) &&
    workflow.delegationTrail.includes(actor.id);
  const stillDecides =
    heldBefore && (await decidableAfterEscalation(db, actor, { id: workflow.id })).has(workflow.id);
  return { takeOver, supervises, stillDecides };
}
