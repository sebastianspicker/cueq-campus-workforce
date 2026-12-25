import type { Prisma } from '@cueq/database';
import type { WorkflowDecisionCommand } from '@cueq/contracts';
import type { PrismaService } from '../../persistence/prisma.service.js';
import type { AuditHelper } from '../audit/public.js';
import type { InboxNotificationsPort } from '../../application/ports/inbox-notifications.port.js';
import type { WorkflowDelegationCrudHelper } from './workflow-delegation-crud.helper.js';
import { lockPersonWrites } from '../../platform/transactions/transaction-lock.helper.js';
import type { WorkflowActor, WorkflowDecisionResult } from './workflow-contracts.js';
import { transitionWorkflowDecision } from './workflow-decision-transition.helper.js';

type WorkflowRuntimeDecisionDependencies = {
  prisma: PrismaService;
  auditHelper: AuditHelper;
  delegationCrud: WorkflowDelegationCrudHelper;
  notifications: InboxNotificationsPort;
};

/** Adapts the injectable runtime collaborators to the explicit decision transition contract. */
export function decideWorkflowTransition(
  dependencies: WorkflowRuntimeDecisionDependencies,
  actor: WorkflowActor,
  command: WorkflowDecisionCommand,
  tx?: Prisma.TransactionClient,
): Promise<WorkflowDecisionResult> {
  return transitionWorkflowDecision({ ...dependencies, lockPersonWrites }, { actor, command, tx });
}
