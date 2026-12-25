import { describe, expect, it, vi } from 'vitest';
import { Role, WorkflowType } from '@cueq/database';
import { decidableAfterEscalation, takenByEscalation } from './request-standing.js';

const move = (action: string, from: string | null, to: string | null) => ({
  entityId: 'w1',
  action: `WORKFLOW_${action}`,
  before: { approverId: from },
  after: { approverId: to },
});
const escalated = move('ESCALATED', 'lead', 'hr');

describe('who had the request taken away by escalation', () => {
  it.each([
    ['the holder at that time', [escalated], true],
    [
      'not after getting it back and handing it on',
      [escalated, move('DELEGATED', 'hr', 'lead'), move('DELEGATED', 'lead', 'deputy')],
      false,
    ],
    [
      'again after a second escalation',
      [move('DELEGATED', 'lead', 'hr'), move('DELEGATED', 'hr', 'lead'), escalated],
      true,
    ],
    ['not after a change of supervisor', [move('REASSIGNED', 'lead', 'other')], false],
    ['not when the escalation found nobody else', [move('ESCALATED', 'lead', 'lead')], false],
  ])('%s', (_name, handovers, expected) => {
    expect(takenByEscalation(handovers, 'lead')).toBe(expected);
  });
});

describe('what the earlier approver may still decide', () => {
  const decidable = (role: Role, supervised: boolean) =>
    decidableAfterEscalation(
      {
        workflowInstance: {
          findMany: vi.fn(async () => [
            { id: 'w1', type: WorkflowType.LEAVE_REQUEST, assignmentId: 'a' },
          ]),
        },
        auditEntry: { findMany: vi.fn(async () => [escalated]) },
        employmentTerm: {
          findMany: vi.fn(async () => (supervised ? [{ assignmentId: 'a' }] : [])),
        },
      } as never,
      { id: 'lead', role },
    );

  it.each([
    [Role.TEAM_LEAD, false, ['w1']],
    [Role.EMPLOYEE, true, ['w1']],
    // Lost the role, or left: former staff count as employees and supervise nobody.
    [Role.EMPLOYEE, false, []],
  ])('as %s, supervisor %s', async (role, supervised, expected) => {
    expect([...(await decidable(role, supervised))]).toEqual(expected);
  });
});
