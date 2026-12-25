/** Injectable provider for workflow runtime operations. */
import { Inject, Injectable } from '@nestjs/common';
import type { Prisma, WorkflowPolicy, WorkflowType } from '@cueq/database';
import type {
  WorkflowAction,
  WorkflowDecisionCommand,
  WorkflowInboxQuery,
  WorkflowPolicyUpsert,
} from '@cueq/contracts';
import { PrismaService } from '../../persistence/prisma.service.js';
import { WorkflowAssignmentHelper } from './workflow-assignment.helper.js';
import { WorkflowDelegationCrudHelper } from './workflow-delegation-crud.helper.js';
import { normalizeWorkflowAction } from './workflow-action-visibility.js';
import {
  getWorkflowDetail,
  listWorkflowInbox,
  type VisibleWorkflow,
} from './workflow-runtime-query.js';
import type {
  WorkflowActor,
  WorkflowAssignmentInput,
  WorkflowAssignmentResult,
} from './workflow-contracts.js';

export type {
  WorkflowActor,
  WorkflowAssignmentInput,
  WorkflowAssignmentResult,
} from './workflow-contracts.js';

@Injectable()
export class WorkflowRuntimeService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(WorkflowAssignmentHelper) private readonly assignmentHelper: WorkflowAssignmentHelper,
    @Inject(WorkflowDelegationCrudHelper)
    private readonly delegationCrud: WorkflowDelegationCrudHelper,
  ) {}

  normalizeAction(command: WorkflowDecisionCommand): WorkflowAction {
    return normalizeWorkflowAction(command);
  }

  async listInbox(actor: WorkflowActor, query: WorkflowInboxQuery) {
    return listWorkflowInbox(this.prisma, actor, query);
  }

  async getDetail(actor: WorkflowActor, workflowId: string): Promise<VisibleWorkflow> {
    return getWorkflowDetail(this.prisma, actor, workflowId);
  }

  async buildWorkflowAssignment(
    input: WorkflowAssignmentInput,
    tx?: Prisma.TransactionClient,
  ): Promise<WorkflowAssignmentResult> {
    return this.assignmentHelper.buildWorkflowAssignment(input, tx);
  }

  async listPolicies(): Promise<WorkflowPolicy[]> {
    return this.assignmentHelper.listPolicies();
  }

  async getPolicy(type: WorkflowType): Promise<WorkflowPolicy | null> {
    return this.assignmentHelper.getPolicy(type);
  }

  async listPolicyHistory(
    type: WorkflowType,
  ): Promise<{ entries: WorkflowPolicy[]; total: number }> {
    return this.assignmentHelper.listPolicyHistory(type);
  }

  async upsertPolicy(
    type: WorkflowType,
    payload: WorkflowPolicyUpsert,
    actorId?: string,
  ): Promise<WorkflowPolicy> {
    return this.assignmentHelper.upsertPolicy(type, payload, actorId);
  }

  async escalateOverdueWorkflows(now = new Date()) {
    return this.assignmentHelper.escalateOverdueWorkflows(now);
  }

  async listDelegationCandidates(query: { delegatorId: string; workflowType?: WorkflowType }) {
    return this.delegationCrud.listCandidates(query);
  }

  async listDelegations(query: { delegatorId?: string; workflowType?: WorkflowType }) {
    return this.delegationCrud.listDelegations(query);
  }

  async createDelegation(
    actorId: string,
    payload: Parameters<WorkflowDelegationCrudHelper['createDelegation']>[1],
  ) {
    return this.delegationCrud.createDelegation(actorId, payload);
  }

  async updateDelegation(
    actorId: string,
    id: string,
    payload: Parameters<WorkflowDelegationCrudHelper['updateDelegation']>[2],
    ownerId?: string,
  ) {
    return this.delegationCrud.updateDelegation(actorId, id, payload, ownerId);
  }

  async deleteDelegation(actorId: string, id: string, ownerId?: string) {
    return this.delegationCrud.deleteDelegation(actorId, id, ownerId);
  }
}
