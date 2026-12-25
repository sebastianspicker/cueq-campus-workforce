import { describe, expect, it, vi } from 'vitest';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Role, WorkflowStatus, WorkflowType } from '@cueq/database';
import { transitionWorkflowDecision } from './workflow-decision-transition.helper.js';
import { decideWorkflowSubmission } from './workflow-domain-decision.js';

const baseWorkflow = {
  id: 'w1',
  type: WorkflowType.LEAVE_REQUEST,
  status: WorkflowStatus.PENDING,
  requesterId: 'requester',
  approverId: 'b',
  assignmentId: 'assignment-1',
  delegationTrail: ['a', 'b'],
};

describe('inline delegation depth', () => {
  it('rejects a delegation beyond the policy maxDelegationDepth', async () => {
    const tx = {
      workflowInstance: { findUnique: vi.fn(async () => baseWorkflow) },
      workflowPolicy: { findFirst: vi.fn(async () => ({ maxDelegationDepth: 2 })) },
      auditEntry: { count: vi.fn(async () => 2) },
    };
    const delegationCrud = { validateInlineDelegation: vi.fn() };

    await expect(
      transitionWorkflowDecision(
        {
          prisma: {} as never,
          auditHelper: { appendAudit: vi.fn() },
          delegationCrud,
          lockPersonWrites: vi.fn(),
          notifications: { append: vi.fn() },
        },
        {
          actor: { id: 'b', role: Role.TEAM_LEAD, organizationUnitId: 'unit-a' },
          command: { workflowId: 'w1', action: 'DELEGATE', delegateToId: 'c' },
          tx: tx as never,
        },
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(delegationCrud.validateInlineDelegation).not.toHaveBeenCalled();
  });
});

describe('delegating', () => {
  const policy = { maxDelegationDepth: 2, escalationDeadlineHours: 48 };
  // Friday 18 December 2026, 09:55 in Berlin, five minutes before the request is due.
  const now = new Date('2026-12-18T08:55:00Z');
  const due = new Date('2026-12-18T09:00:00Z');

  const delegate = async (earlierDelegations: number) => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    const workflow = {
      ...baseWorkflow,
      // Escalations have made the trail longer than the depth limit.
      delegationTrail: ['a', 'x', 'y', 'b'],
      dueAt: due,
    };
    const updateMany = vi.fn(async (_args: { data: { dueAt?: Date } }) => ({ count: 1 }));
    const audit = { appendAudit: vi.fn() };
    const notifications = { append: vi.fn() };
    try {
      await transitionWorkflowDecision(
        {
          prisma: {} as never,
          auditHelper: audit,
          delegationCrud: { validateInlineDelegation: vi.fn() },
          lockPersonWrites: vi.fn(),
          notifications,
        },
        {
          actor: { id: 'b', role: Role.TEAM_LEAD, organizationUnitId: 'unit-a' },
          command: { workflowId: 'w1', action: 'DELEGATE', delegateToId: 'c' },
          tx: {
            workflowPolicy: { findFirst: vi.fn(async () => policy) },
            auditEntry: { count: vi.fn(async () => earlierDelegations) },
            employmentTerm: { findFirst: vi.fn(async () => null) },
            workflowInstance: {
              findUnique: vi.fn(async () => workflow),
              findUniqueOrThrow: vi.fn(async () => ({ ...workflow, approverId: 'c' })),
              updateMany,
            },
          } as never,
        },
      );
    } finally {
      vi.useRealTimers();
    }
    return { data: updateMany.mock.calls[0]?.[0].data, audit, notifications };
  };

  it('gives the first deputy a new deadline and records both', async () => {
    const { data, audit } = await delegate(0);
    const extended = new Date('2026-12-22T08:55:00Z');
    expect(data?.dueAt).toEqual(extended);
    expect(audit.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        before: expect.objectContaining({ dueAt: due.toISOString() }),
        after: expect.objectContaining({ dueAt: extended.toISOString() }),
      }),
      expect.anything(),
    );
  });

  it('extends a request only once', async () => {
    const { data } = await delegate(1);
    expect(data?.dueAt).toBeUndefined();
  });

  it('tells the deputy that the request waits for them', async () => {
    const { notifications } = await delegate(0);
    expect(notifications.append).toHaveBeenCalledWith(expect.anything(), [
      expect.objectContaining({ recipientId: 'c', messageCode: 'WORKFLOW_ASSIGNED' }),
    ]);
  });
});

describe('decision authorization order', () => {
  it('answers 403 for the requester before any closing guard or audit work runs', async () => {
    const tx = {
      workflowInstance: {
        findUnique: vi.fn(async () => ({ ...baseWorkflow, approverId: 'requester' })),
      },
    };
    const closingLockHelper = {
      assertClosingPeriodUnlockedForRangeInTransaction: vi.fn(),
      rethrowWithDurableClosingAudit: vi.fn(),
    };
    const sideEffectsHelper = { validatePreApproval: vi.fn() };
    const assignmentHelper = {
      resolveInterval: vi.fn(async () => ({ organizationUnitId: 'unit-a' })),
    };

    await expect(
      decideWorkflowSubmission(
        {
          prisma: { $transaction: async (run: (client: unknown) => unknown) => run(tx) },
          personHelper: { personForUser: vi.fn(async () => ({ id: 'requester' })) },
          assignmentHelper,
          workflowRuntimeService: { normalizeAction: () => 'APPROVE' },
          workflowDecisionService: { decide: vi.fn() },
          sideEffectsHelper,
          closingLockHelper,
        } as never,
        { role: Role.TEAM_LEAD } as never,
        'clh3am5gv0000qzr8w5n6x7y9',
        { action: 'APPROVE' },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(sideEffectsHelper.validatePreApproval).not.toHaveBeenCalled();
    expect(closingLockHelper.rethrowWithDurableClosingAudit).not.toHaveBeenCalled();
    expect(tx.workflowInstance.findUnique).toHaveBeenCalledTimes(1);
  });
});

describe('a decision that comes too late', () => {
  const decide = (workflow: object, actor: { id: string; role: Role }) =>
    transitionWorkflowDecision(
      {
        prisma: {} as never,
        auditHelper: { appendAudit: vi.fn() },
        delegationCrud: { validateInlineDelegation: vi.fn() },
        lockPersonWrites: vi.fn(),
        notifications: { append: vi.fn() },
      },
      {
        actor: { ...actor, organizationUnitId: 'unit-a' },
        command: { workflowId: 'w1', action: 'APPROVE' },
        tx: { workflowInstance: { findUnique: vi.fn(async () => workflow) } } as never,
      },
    );

  it('answers 409 when someone else has decided meanwhile', async () => {
    const decided = { ...baseWorkflow, status: WorkflowStatus.APPROVED };
    await expect(decide(decided, { id: 'b', role: Role.TEAM_LEAD })).rejects.toMatchObject({
      response: { code: 'WORKFLOW_ALREADY_DECIDED' },
    });
    await expect(decide(decided, { id: 'x', role: Role.TEAM_LEAD })).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('answers 409 to the former approver of a request that moved on', async () => {
    await expect(decide(baseWorkflow, { id: 'a', role: Role.TEAM_LEAD })).rejects.toMatchObject({
      response: { code: 'WORKFLOW_HANDED_OVER' },
    });
  });
});

describe('takeover', () => {
  it('records the HR person who decided as the approver and keeps the former one', async () => {
    const escalated = { ...baseWorkflow, status: WorkflowStatus.ESCALATED };
    const updateMany = vi.fn(async () => ({ count: 1 }));
    await transitionWorkflowDecision(
      {
        prisma: {} as never,
        auditHelper: { appendAudit: vi.fn() },
        delegationCrud: { validateInlineDelegation: vi.fn() },
        lockPersonWrites: vi.fn(),
        notifications: { append: vi.fn() },
      },
      {
        actor: { id: 'hr', role: Role.HR, organizationUnitId: 'unit-z' },
        command: { workflowId: 'w1', action: 'APPROVE' },
        tx: {
          auditEntry: { findMany: vi.fn(async () => []) },
          workflowInstance: {
            findUnique: vi.fn(async () => escalated),
            findUniqueOrThrow: vi.fn(async () => escalated),
            updateMany,
          },
        } as never,
      },
    );
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ approverId: 'hr', delegationTrail: ['a', 'b', 'hr'] }),
      }),
    );
  });
});

describe('the decision reason', () => {
  const decisionData = async (command: object, decisionReason: string | null) => {
    const updateMany = vi.fn(async (_args: { data: { decisionReason: string | null } }) => ({
      count: 1,
    }));
    const workflow = { ...baseWorkflow, delegationTrail: ['b'], decisionReason };
    await transitionWorkflowDecision(
      {
        prisma: {} as never,
        auditHelper: { appendAudit: vi.fn() },
        delegationCrud: { validateInlineDelegation: vi.fn() },
        lockPersonWrites: vi.fn(),
        notifications: { append: vi.fn() },
      },
      {
        actor: { id: 'b', role: Role.TEAM_LEAD, organizationUnitId: 'unit-a' },
        command: { workflowId: 'w1', ...command },
        tx: {
          workflowPolicy: { findFirst: vi.fn(async () => null) },
          auditEntry: { count: vi.fn(async () => 0) },
          employmentTerm: { findFirst: vi.fn(async () => null) },
          workflowInstance: {
            findUnique: vi.fn(async () => workflow),
            findUniqueOrThrow: vi.fn(async () => workflow),
            updateMany,
          },
        } as never,
      },
    );
    return updateMany.mock.calls[0]?.[0].data.decisionReason;
  };

  it('never stores why a request was handed on', async () => {
    const data = await decisionData(
      { action: 'DELEGATE', delegateToId: 'c', reason: 'I am in hospital until Friday' },
      null,
    );
    expect(data).toBeNull();
  });

  it('does not take over an earlier note when the decision has none', async () => {
    await expect(decisionData({ action: 'APPROVE' }, 'I am in hospital')).resolves.toBeNull();
  });
});

describe('the notice to the colleague of a swap', () => {
  it('is its own kind, as the colleague may not open the request', async () => {
    const workflow = {
      ...baseWorkflow,
      type: WorkflowType.SHIFT_SWAP,
      subjectPersonId: 'requester',
      requestPayload: { toPersonId: 'colleague' },
    };
    const notifications = { append: vi.fn() };

    await transitionWorkflowDecision(
      {
        prisma: {} as never,
        auditHelper: { appendAudit: vi.fn() },
        delegationCrud: { validateInlineDelegation: vi.fn() },
        lockPersonWrites: vi.fn(),
        notifications,
      },
      {
        actor: { id: 'b', role: Role.SHIFT_PLANNER, organizationUnitId: 'unit-a' },
        command: { workflowId: 'w1', action: 'APPROVE', reason: 'Fine with the roster.' },
        tx: {
          workflowInstance: {
            findUnique: vi.fn(async () => workflow),
            findUniqueOrThrow: vi.fn(async () => ({ ...workflow, status: 'APPROVED' })),
            updateMany: vi.fn(async () => ({ count: 1 })),
          },
        } as never,
      },
    );

    expect(notifications.append).toHaveBeenCalledWith(expect.anything(), [
      expect.objectContaining({ recipientId: 'requester', messageCode: 'WORKFLOW_APPROVED' }),
      expect.objectContaining({ recipientId: 'colleague', messageCode: 'SHIFT_SWAP_APPROVED' }),
    ]);
  });
});
