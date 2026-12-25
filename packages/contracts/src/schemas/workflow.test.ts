import { describe, expect, it } from 'vitest';
import { WorkflowDecisionBodySchema } from './workflow.js';

describe('a rejection', () => {
  it('needs a reason, however it is phrased', () => {
    for (const body of [{ action: 'REJECT' }, { decision: 'REJECTED', reason: '   ' }]) {
      expect(WorkflowDecisionBodySchema.safeParse(body).success).toBe(false);
    }
    expect(
      WorkflowDecisionBodySchema.safeParse({ action: 'REJECT', reason: 'Exam week' }).success,
    ).toBe(true);
    expect(WorkflowDecisionBodySchema.safeParse({ action: 'APPROVE' }).success).toBe(true);
  });
});
