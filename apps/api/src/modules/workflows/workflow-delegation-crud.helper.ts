/** Injectable provider for workflow-delegation CRUD operations. */
import type { WorkflowDelegationRule, WorkflowType } from '@cueq/database';
import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../../persistence/prisma.service.js';
import { AuditHelper } from '../audit/public.js';
import {
  createWorkflowDelegationInTransaction,
  deleteWorkflowDelegationInTransaction,
  type CreateDelegationPayload,
  type UpdateDelegationPayload,
  updateWorkflowDelegationInTransaction,
} from './workflow-delegation-mutation.helper.js';
import {
  delegationCandidates,
  validateInlineDelegation,
} from './workflow-delegation-validation.helper.js';

@Injectable()
export class WorkflowDelegationCrudHelper {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditHelper) private readonly auditHelper: AuditHelper,
  ) {}

  async validateInlineDelegation(
    input: {
      delegateToId: string;
      actorId: string;
      actorRole: string;
      actorOrganizationUnitId: string;
      requesterId: string;
      affectedPersonIds?: string[];
      workflowType: WorkflowType;
    },
    db: Pick<PrismaService, 'person'> = this.prisma,
  ) {
    return validateInlineDelegation(input, db);
  }

  async listCandidates(query: { delegatorId: string; workflowType?: WorkflowType }) {
    return delegationCandidates(
      { delegatorId: query.delegatorId, workflowType: query.workflowType ?? null },
      this.prisma,
    );
  }

  async listDelegations(query: { delegatorId?: string; workflowType?: WorkflowType }) {
    const rules = await this.prisma.workflowDelegationRule.findMany({
      where: { delegatorId: query.delegatorId, workflowType: query.workflowType },
      orderBy: [{ delegatorId: 'asc' }, { priority: 'desc' }, { createdAt: 'asc' }],
    });
    return this.withNames(rules);
  }

  private async withNames(rules: WorkflowDelegationRule[]) {
    const people = await this.prisma.person.findMany({
      where: { id: { in: rules.flatMap((rule) => [rule.delegatorId, rule.delegateId]) } },
      select: { id: true, firstName: true, lastName: true },
    });
    const names = new Map(people.map((one) => [one.id, `${one.firstName} ${one.lastName}`]));
    return rules.map((rule) => ({
      ...rule,
      delegatorName: names.get(rule.delegatorId) ?? null,
      delegateName: names.get(rule.delegateId) ?? null,
    }));
  }

  async createDelegation(actorId: string, payload: CreateDelegationPayload) {
    const created = await this.prisma.$transaction((tx) =>
      createWorkflowDelegationInTransaction(tx, this.auditHelper, actorId, payload),
    );
    const [named] = await this.withNames([created]);
    return named;
  }

  async updateDelegation(
    actorId: string,
    id: string,
    payload: UpdateDelegationPayload,
    ownerId?: string,
  ) {
    const updated = await this.prisma.$transaction((tx) =>
      updateWorkflowDelegationInTransaction(tx, this.auditHelper, actorId, id, payload, ownerId),
    );
    const [named] = await this.withNames([updated]);
    return named;
  }

  async deleteDelegation(actorId: string, id: string, ownerId?: string) {
    await this.prisma.$transaction((tx) =>
      deleteWorkflowDelegationInTransaction(tx, this.auditHelper, actorId, id, ownerId),
    );
  }
}
