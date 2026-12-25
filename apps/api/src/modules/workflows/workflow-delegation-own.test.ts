import { ForbiddenException } from '@nestjs/common';
import { Role } from '@cueq/database';
import { describe, expect, it, vi } from 'vitest';
import { delegationCandidatesQuery, workflowDelegationsQuery } from './workflow-domain-queries.js';
import {
  createWorkflowDelegationSubmission,
  deleteWorkflowDelegationSubmission,
  updateWorkflowDelegationSubmission,
} from './workflow-domain-submissions.js';

const lead = 'c000000000000000000000001';
const other = 'c000000000000000000000002';

function collaborators() {
  const runtime = {
    listDelegations: vi.fn(async () => []),
    createDelegation: vi.fn(),
    updateDelegation: vi.fn(),
    deleteDelegation: vi.fn(),
    listDelegationCandidates: vi.fn(async () => []),
  };
  return {
    runtime,
    deps: {
      personHelper: {
        personForUser: async () => ({ id: lead, organizationUnitId: 'cunit00000000000000000001' }),
      },
      workflowRuntimeService: runtime,
    } as never,
  };
}

const user = { role: Role.TEAM_LEAD } as never;
const rule = {
  delegatorId: lead,
  delegateId: other,
  workflowType: 'LEAVE_REQUEST',
  activeFrom: '2027-01-01T00:00:00.000Z',
};

describe('a lead naming their own substitute', () => {
  it('lists, creates, and ends only their own rules', async () => {
    const { runtime, deps } = collaborators();
    await workflowDelegationsQuery(deps, user, {});
    expect(runtime.listDelegations).toHaveBeenCalledWith({ delegatorId: lead });
    await createWorkflowDelegationSubmission(deps, user, rule);
    expect(runtime.createDelegation).toHaveBeenCalledWith(lead, expect.anything());
    await updateWorkflowDelegationSubmission(deps, user, 'rule', { isActive: false });
    expect(runtime.updateDelegation).toHaveBeenCalledWith(lead, 'rule', expect.anything(), lead);
    await deleteWorkflowDelegationSubmission(deps, user, 'rule');
    expect(runtime.deleteDelegation).toHaveBeenCalledWith(lead, 'rule', lead);
  });

  it("cannot touch anyone else's, or reach into another unit", async () => {
    const { runtime, deps } = collaborators();
    await expect(
      (async () => workflowDelegationsQuery(deps, user, { delegatorId: other }))(),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      createWorkflowDelegationSubmission(deps, user, {
        ...rule,
        delegatorId: other,
        delegateId: lead,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      createWorkflowDelegationSubmission(deps, user, {
        ...rule,
        organizationUnitId: 'cunit00000000000000000002',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      delegationCandidatesQuery(deps, user, { delegatorId: other }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(runtime.listDelegationCandidates).not.toHaveBeenCalled();
    expect(runtime.createDelegation).not.toHaveBeenCalled();
  });
});
