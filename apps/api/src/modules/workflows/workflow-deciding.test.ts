/**
 * Deciding, end to end through the submission and escalation entry points, against a store that
 * honours the write conditions. Database locks and isolation need PostgreSQL and are not covered.
 */
import { describe, expect, it, vi } from 'vitest';
import { Role, WorkflowStatus, WorkflowType } from '@cueq/database';
import { escalateOverdueWorkflows } from './workflow-assignment-escalation.js';
import { decideWorkflowTransition } from './workflow-runtime-decision.js';
import { decideWorkflowSubmission } from './workflow-domain-decision.js';
import { normalizeWorkflowAction } from './workflow-action-visibility.js';

const id = 'clh3am5gv0000qzr8w5n6x7y9';
const [second, third] = ['c000000000000000000000002', 'c000000000000000000000003'] as const;
const roles: Record<string, Role> = {
  requester: Role.EMPLOYEE,
  a: Role.TEAM_LEAD,
  [second]: Role.TEAM_LEAD,
  [third]: Role.TEAM_LEAD,
  hr: Role.HR,
  admin: Role.ADMIN,
  supervisor: Role.EMPLOYEE,
  colleague: Role.EMPLOYEE,
};

type Row = Record<string, unknown>;

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, expected]) => {
    const condition = expected as { equals?: unknown } | null;
    if (condition && typeof condition === 'object' && 'equals' in condition) {
      return JSON.stringify(row[key]) === JSON.stringify(condition.equals);
    }
    return JSON.stringify(row[key]) === JSON.stringify(expected);
  });
}

function world() {
  const row: Row = {
    id,
    type: WorkflowType.LEAVE_REQUEST,
    status: WorkflowStatus.PENDING,
    requesterId: 'requester',
    subjectPersonId: 'requester',
    approverId: 'a',
    assignmentId: null,
    entityType: 'Absence',
    entityId: 'absence',
    requestPayload: {},
    delegationTrail: ['a'],
    decisionReason: null,
    decidedAt: null,
    escalationLevel: 0,
    submittedAt: new Date('2026-09-01T00:00:00Z'),
    createdAt: new Date('2026-09-01T00:00:00Z'),
    dueAt: new Date('2026-09-03T00:00:00Z'),
  };
  const audit = { appendAudit: vi.fn() };
  const notifications = { append: vi.fn() };
  const policy = {
    type: WorkflowType.LEAVE_REQUEST,
    escalationDeadlineHours: 48,
    escalationRoles: [Role.HR, Role.ADMIN],
    maxDelegationDepth: 5,
  };

  // Writes are undone when the operation fails, as a transaction would.
  const $transaction = async (run: (client: unknown) => Promise<unknown>) => {
    const undo: Array<() => void> = [];
    const tx = {
      $queryRaw: vi.fn(async () => [{ acquired: true }]),
      workflowPolicy: { findFirst: vi.fn(async () => policy) },
      absence: { findUnique: vi.fn(async () => null) },
      employmentTerm: {
        findFirst: vi.fn(async () => null),
        findMany: vi.fn(async ({ where }: { where: { supervisorId: string } }) =>
          where.supervisorId === 'supervisor' ? [{ assignmentId: 'appointment' }] : [],
        ),
      },
      workflowDelegationRule: { findMany: vi.fn(async () => []) },
      auditEntry: {
        findMany: vi.fn(async ({ where }: { where: { action: { in: string[] } } }) =>
          audit.appendAudit.mock.calls
            .map(([entry]) => entry)
            .filter((entry) => where.action.in.includes(entry.action)),
        ),
        count: vi.fn(
          async () =>
            audit.appendAudit.mock.calls.filter(([entry]) => entry.action === 'WORKFLOW_DELEGATED')
              .length,
        ),
      },
      person: {
        findUnique: vi.fn(async ({ where }: { where: { id: string } }) => ({
          role: roles[where.id],
        })),
        findMany: vi.fn(
          async ({ where }: { where: { id: { in?: string[] }; role: { in?: Role[] } } }) =>
            Object.entries(roles)
              .filter(
                ([personId, role]) =>
                  (!where.id.in || where.id.in.includes(personId)) &&
                  (!where.role.in || where.role.in.includes(role)),
              )
              .map(([personId, role]) => ({
                id: personId,
                role,
                organizationUnitId: 'unit',
                employmentAssignments: [],
              })),
        ),
      },
      workflowInstance: {
        findMany: vi.fn(async () => [{ ...row }]),
        findUnique: vi.fn(async () => ({ ...row })),
        findUniqueOrThrow: vi.fn(async () => ({ ...row })),
        updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
          const { dueAt: _dueAt, ...conditions } = where;
          if (!matches(row, conditions)) return { count: 0 };
          const before = { ...row };
          undo.push(() => Object.assign(row, before));
          Object.assign(row, data);
          return { count: 1 };
        }),
      },
    };
    try {
      return await run(tx);
    } catch (error) {
      undo.reverse().forEach((restore) => restore());
      throw error;
    }
  };

  const effects = {
    validatePreApproval: vi.fn(async () => {}),
    applyDecisionSideEffects: vi.fn(async () => {}),
  };
  const decide = (actorId: string, body: object) =>
    decideWorkflowSubmission(
      {
        prisma: { $transaction },
        personHelper: {
          personForUser: async () => ({ id: actorId, organizationUnitId: 'unit' }),
        },
        assignmentHelper: { resolveInterval: async () => ({}) },
        workflowRuntimeService: { normalizeAction: normalizeWorkflowAction },
        workflowDecisionService: {
          decide: (actor: never, command: never, tx: never) =>
            decideWorkflowTransition(
              {
                prisma: {} as never,
                auditHelper: audit as never,
                delegationCrud: { validateInlineDelegation: vi.fn() } as never,
                notifications,
              },
              actor,
              command,
              tx,
            ),
        },
        sideEffectsHelper: effects,
        closingLockHelper: {},
      } as never,
      { role: roles[actorId] } as never,
      id,
      body,
    );
  const escalate = (now: Date) =>
    escalateOverdueWorkflows(
      {
        $transaction,
        workflowPolicy: { findMany: async () => [policy] },
        workflowInstance: { findMany: async () => [{ ...row }] },
      } as never,
      audit,
      now,
      notifications,
    );
  return { row, audit, notifications, effects, decide, escalate };
}

/** Sorted: which of two simultaneous attempts wins is not the point. */
const outcomes = async (attempts: Array<Promise<unknown>>) =>
  (await Promise.allSettled(attempts))
    .map((result) =>
      result.status === 'fulfilled' ? 'done' : (result.reason.response.code as string),
    )
    .sort();

describe('deciding a request', () => {
  it('lets exactly one of two simultaneous decisions through', async () => {
    const { decide, row, effects } = world();
    // Escalated, so HR may decide next to the approver.
    row.status = WorkflowStatus.ESCALATED;
    await expect(
      outcomes([
        decide('a', { action: 'APPROVE' }),
        decide('hr', { action: 'REJECT', reason: 'Exam week' }),
      ]),
    ).resolves.toEqual(['WORKFLOW_DECISION_IN_PROGRESS', 'done']);
    expect([WorkflowStatus.APPROVED, WorkflowStatus.REJECTED]).toContain(row.status);
    expect(effects.applyDecisionSideEffects).toHaveBeenCalledTimes(1);
  });

  it('lets either the withdrawal or the approval win, not both', async () => {
    const { decide, row } = world();
    await expect(
      outcomes([decide('requester', { action: 'CANCEL' }), decide('a', { action: 'APPROVE' })]),
    ).resolves.toEqual(['WORKFLOW_DECISION_IN_PROGRESS', 'done']);
    expect([WorkflowStatus.CANCELLED, WorkflowStatus.APPROVED]).toContain(row.status);
  });

  it('leaves the request open when the effect of an approval fails', async () => {
    const { decide, row, effects } = world();
    effects.applyDecisionSideEffects.mockRejectedValueOnce(new Error('effect'));
    await expect(decide('a', { action: 'APPROVE' })).rejects.toThrow('effect');
    expect(row).toMatchObject({ status: WorkflowStatus.PENDING, approverId: 'a' });
  });

  it('escalates once when two processes run at the same time', async () => {
    const { escalate, row, audit } = world();
    const now = new Date('2026-09-10T00:00:00Z');
    await Promise.all([escalate(now), escalate(now)]);
    expect(row).toMatchObject({ escalationLevel: 1, approverId: 'hr' });
    expect(audit.appendAudit).toHaveBeenCalledTimes(1);
  });

  it('follows a chain of delegations to the last one', async () => {
    const { decide, row } = world();
    await decide('a', { action: 'DELEGATE', delegateToId: second });
    await decide(second, { action: 'DELEGATE', delegateToId: third });
    await expect(outcomes([decide('a', { action: 'APPROVE' })])).resolves.toEqual([
      'WORKFLOW_HANDED_OVER',
    ]);
    await decide(third, { action: 'APPROVE' });
    expect(row).toMatchObject({
      status: WorkflowStatus.APPROVED,
      approverId: third,
      delegationTrail: ['a', second, third],
    });
  });

  it('lets the named supervisor decide without an approver role, and nobody else', async () => {
    for (const [approverId, allowed] of [
      ['supervisor', true],
      ['colleague', false],
    ] as const) {
      const { decide, row } = world();
      Object.assign(row, {
        approverId,
        assignmentId: 'appointment',
        delegationTrail: [approverId],
      });
      if (!allowed) {
        await expect(decide(approverId, { action: 'APPROVE' })).rejects.toMatchObject({
          status: 403,
        });
        continue;
      }
      await expect(
        decide(approverId, { action: 'DELEGATE', delegateToId: second }),
      ).rejects.toMatchObject({ status: 403 });
      await decide(approverId, { action: 'APPROVE' });
      expect(row).toMatchObject({ status: WorkflowStatus.APPROVED, approverId });
    }
  });

  it('lets the approver decide after the request has escalated, until somebody has', async () => {
    const { decide, escalate, row } = world();
    await escalate(new Date('2026-09-10T00:00:00Z'));
    expect(row).toMatchObject({ status: WorkflowStatus.ESCALATED, approverId: 'hr' });
    await decide('a', { action: 'APPROVE' });
    expect(row).toMatchObject({ status: WorkflowStatus.APPROVED, approverId: 'a' });
    await expect(outcomes([decide('hr', { action: 'REJECT', reason: 'x' })])).resolves.toEqual([
      'WORKFLOW_ALREADY_DECIDED',
    ]);
  });

  it('does not give a request back to somebody who had handed it on', async () => {
    const { decide, escalate, row } = world();
    await decide('a', { action: 'DELEGATE', delegateToId: second });
    // The first deputy gets a whole new deadline.
    row.dueAt = new Date('2026-09-03T00:00:00Z');
    await escalate(new Date('2026-09-10T00:00:00Z'));
    await expect(outcomes([decide('a', { action: 'APPROVE' })])).resolves.toEqual([
      'WORKFLOW_HANDED_OVER',
    ]);
    await decide(second, { action: 'APPROVE' });
    expect(row).toMatchObject({ status: WorkflowStatus.APPROVED, approverId: second });
  });

  it('counts only the last loss: back after an escalation and handed on is given up', async () => {
    const { decide, escalate, row } = world();
    await escalate(new Date('2026-09-10T00:00:00Z'));
    await decide('hr', { action: 'DELEGATE', delegateToId: second });
    await decide(second, { action: 'DELEGATE', delegateToId: third });
    expect(row).toMatchObject({ status: WorkflowStatus.ESCALATED, approverId: third });
    // The first approver lost it to the escalation, the second gave it away.
    await expect(outcomes([decide(second, { action: 'APPROVE' })])).resolves.toEqual([
      'WORKFLOW_HANDED_OVER',
    ]);
    await decide('a', { action: 'APPROVE' });
    expect(row).toMatchObject({ status: WorkflowStatus.APPROVED, approverId: 'a' });
  });

  it('tells each new approver, and the requester the outcome', async () => {
    const { decide, escalate, notifications } = world();
    await escalate(new Date('2026-09-10T00:00:00Z'));
    await decide('hr', { action: 'DELEGATE', delegateToId: second });
    await decide(second, { action: 'REJECT', reason: 'Exam week' });
    expect(
      notifications.append.mock.calls
        .flatMap(([, entries]) => entries)
        .map((entry) => [entry.recipientId, entry.messageCode]),
    ).toEqual([
      ['hr', 'WORKFLOW_ASSIGNED'],
      [second, 'WORKFLOW_ASSIGNED'],
      ['requester', 'WORKFLOW_REJECTED'],
    ]);
  });
});
