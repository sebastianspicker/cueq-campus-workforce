/** Injectable provider for workflow policy, routing, and overdue-escalation operations. */
import { Inject, Injectable } from '@nestjs/common';
import type { Prisma, WorkflowType } from '@cueq/database';
import type { WorkflowPolicyUpsert } from '@cueq/contracts';
import { PrismaService } from '../../persistence/prisma.service.js';
import { AuditHelper } from '../audit/public.js';
import {
  INBOX_NOTIFICATIONS_PORT,
  type InboxNotificationsPort,
} from '../../application/ports/inbox-notifications.port.js';
import {
  getActiveWorkflowPolicy,
  listActiveWorkflowPolicies,
  listWorkflowPolicyHistory,
  upsertWorkflowPolicy,
} from './workflow-assignment-policy.js';
import { buildWorkflowAssignmentInTransaction } from './workflow-assignment-routing.js';
import { escalateOverdueWorkflows } from './workflow-assignment-escalation.js';
import type { WorkflowAssignmentInput, WorkflowAssignmentResult } from './workflow-contracts.js';
export { WORKFLOW_ROUTING_LOCK_SCOPE } from './workflow-assignment-policy.js';

@Injectable()
export class WorkflowAssignmentHelper {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditHelper) private readonly auditHelper: AuditHelper,
    @Inject(INBOX_NOTIFICATIONS_PORT) private readonly notifications: InboxNotificationsPort,
  ) {}

  async buildWorkflowAssignment(
    input: WorkflowAssignmentInput,
    tx?: Prisma.TransactionClient,
  ): Promise<WorkflowAssignmentResult> {
    if (tx) return buildWorkflowAssignmentInTransaction(tx, input);
    return this.prisma.$transaction((transaction) =>
      buildWorkflowAssignmentInTransaction(transaction, input),
    );
  }

  getPolicy(type: WorkflowType) {
    return getActiveWorkflowPolicy(this.prisma, type);
  }

  listPolicies() {
    return listActiveWorkflowPolicies(this.prisma);
  }

  listPolicyHistory(type: WorkflowType) {
    return listWorkflowPolicyHistory(this.prisma, type);
  }

  upsertPolicy(type: WorkflowType, payload: WorkflowPolicyUpsert, actorId?: string) {
    return upsertWorkflowPolicy(this.prisma, this.auditHelper, type, payload, actorId);
  }

  escalateOverdueWorkflows(now = new Date()) {
    return escalateOverdueWorkflows(this.prisma, this.auditHelper, now, this.notifications);
  }
}
