import { describe, expect, it } from 'vitest';
import { transitionWorkflow } from './index.js';

describe('workflow transition state machine through the public domain API', () => {
  it.each([
    ['DRAFT', 'SUBMIT', 'SUBMITTED'],
    ['SUBMITTED', 'SUBMIT', 'PENDING'],
    ['SUBMITTED', 'DELEGATE', 'SUBMITTED'],
    ['PENDING', 'APPROVE', 'APPROVED'],
    ['PENDING', 'REJECT', 'REJECTED'],
    ['PENDING', 'ESCALATE', 'ESCALATED'],
    ['ESCALATED', 'ESCALATE', 'ESCALATED'],
    ['ESCALATED', 'APPROVE', 'APPROVED'],
    ['ESCALATED', 'REJECT', 'REJECTED'],
    ['DRAFT', 'CANCEL', 'CANCELLED'],
  ] as const)('allows %s -> %s -> %s', (currentStatus, decision, nextStatus) => {
    expect(
      transitionWorkflow({
        workflowId: 'workflow-1',
        actorId: 'actor-1',
        currentStatus,
        decision,
        at: '2026-03-01T09:00:00.000Z',
      }),
    ).toEqual({ ok: true, nextStatus, decidedAt: '2026-03-01T09:00:00.000Z', violations: [] });
  });

  it.each([
    ['DRAFT', 'APPROVE'],
    ['APPROVED', 'CANCEL'],
    ['REJECTED', 'SUBMIT'],
    ['CANCELLED', 'DELEGATE'],
  ] as const)('rejects an unavailable decision from %s', (currentStatus, decision) => {
    const result = transitionWorkflow({
      workflowId: 'workflow-1',
      actorId: 'actor-1',
      reason: 'test',
      currentStatus,
      decision,
      at: '2026-03-01T09:00:00.000Z',
    });

    expect(result).toMatchObject({ ok: false, nextStatus: currentStatus });
    expect(result.violations[0]).toMatchObject({
      code: 'INVALID_TRANSITION',
      context: { reason: 'test' },
    });
  });
});
