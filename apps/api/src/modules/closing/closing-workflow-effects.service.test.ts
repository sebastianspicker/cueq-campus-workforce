import { ClosingStatus, WorkflowType } from '@cueq/database';
import { describe, expect, it, vi } from 'vitest';
import { ClosingWorkflowEffectsService } from './closing-workflow-effects.service.js';

function fixture(period: { status: ClosingStatus; closedAt?: Date; leadApprovedAt?: Date }) {
  const update = vi.fn();
  const tx = {
    $queryRaw: async () => [{ acquired: true }],
    closingPeriod: {
      findUnique: async () => ({ id: 'period-1', closedAt: null, ...period }),
      update,
    },
    workflowInstance: {
      findUniqueOrThrow: async () => ({ createdAt: new Date('2026-04-10T00:00:00.000Z') }),
    },
  };
  const appendAudit = vi.fn();
  const effects = new ClosingWorkflowEffectsService({ appendAudit } as never);
  const apply = (action: 'APPROVE' | 'REJECT') =>
    effects.applyWorkflowEffect({
      actorId: 'hr-2',
      action,
      decision: {
        id: 'workflow-1',
        type: WorkflowType.POST_CLOSE_CORRECTION,
        entityType: 'ClosingPeriod',
        entityId: 'period-1',
      } as never,
      tx: tx as never,
    });
  return { apply, update, appendAudit };
}

describe('approval of a post-close correction', () => {
  it('moves the exported period into review and asks for both signatures again', async () => {
    const f = fixture({ status: ClosingStatus.EXPORTED });
    await f.apply('APPROVE');
    expect(f.update).toHaveBeenCalledWith({
      where: { id: 'period-1' },
      data: expect.objectContaining({
        status: ClosingStatus.REVIEW,
        leadApprovedAt: null,
        leadApprovedById: null,
        leadApprovalOverrideReason: null,
        hrApprovedAt: null,
        hrApprovedById: null,
        lockSource: 'HR_CORRECTION',
      }),
    });
    expect(f.appendAudit).toHaveBeenCalledTimes(1);
  });

  it('changes nothing when the request is rejected', async () => {
    const f = fixture({ status: ClosingStatus.EXPORTED });
    await f.apply('REJECT');
    expect(f.update).not.toHaveBeenCalled();
  });

  it('joins a round that is already open', async () => {
    const f = fixture({ status: ClosingStatus.REVIEW });
    await f.apply('APPROVE');
    expect(f.update).not.toHaveBeenCalled();
  });

  it('takes back a signature given before a further request of the round', async () => {
    const f = fixture({
      status: ClosingStatus.REVIEW,
      leadApprovedAt: new Date('2026-04-12T00:00:00.000Z'),
    });
    await f.apply('APPROVE');
    expect(f.update).toHaveBeenCalledWith({
      where: { id: 'period-1' },
      data: { leadApprovedAt: null, leadApprovedById: null, leadApprovalOverrideReason: null },
    });
    expect(f.appendAudit).toHaveBeenCalledTimes(1);
  });

  it('refuses a request from before the latest approval of the month', async () => {
    const f = fixture({
      status: ClosingStatus.EXPORTED,
      closedAt: new Date('2026-04-20T00:00:00.000Z'),
    });
    await expect(f.apply('APPROVE')).rejects.toMatchObject({
      response: { code: 'CLOSING_CORRECTION_OUTDATED' },
    });
    expect(f.update).not.toHaveBeenCalled();
  });
});

describe('leave approved in a month under review', () => {
  const day = new Date('2026-11-30T00:00:00.000Z');
  async function approve(requestPayload: object, status = 'APPROVED', stillInReview = 1) {
    const signed = { id: 'period-1', leadApprovedAt: new Date('2026-12-01T09:00:00.000Z') };
    const findMany = vi.fn(async (_query: { where: unknown }) => [signed]);
    const terms = vi.fn(async (_query: { where: unknown }) => [{ organizationUnitId: 'unit-a' }]);
    const update = vi.fn(async (_query: { where: unknown }) => ({ count: stillInReview }));
    const appendAudit = vi.fn();
    await new ClosingWorkflowEffectsService({ appendAudit } as never).applyWorkflowEffect({
      actorId: 'hr-1',
      action: 'APPROVE',
      decision: {
        id: 'workflow-1',
        type: WorkflowType.LEAVE_REQUEST,
        entityType: 'Absence',
        entityId: 'absence-1',
        requestPayload,
      } as never,
      tx: {
        absence: {
          findUnique: async () => ({ status, assignmentId: 'a', startDate: day, endDate: day }),
        },
        employmentTerm: { findMany: terms },
        closingPeriod: { findMany, updateMany: update },
      } as never,
    });
    return { findMany, terms, update, appendAudit };
  }

  it('makes the signature of the lead due again', async () => {
    const f = await approve({});
    expect(JSON.stringify(f.findMany.mock.calls[0]?.[0].where)).toContain('MANUAL_REVIEW_START');
    expect(f.update).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: 'period-1', status: ClosingStatus.REVIEW }),
      data: { leadApprovedAt: null, leadApprovedById: null, leadApprovalOverrideReason: null },
    });
    expect(f.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'CLOSING_LEAD_SIGNATURE_WITHDRAWN' }),
      expect.anything(),
    );
  });

  it('looks only at the unit of those days, and not at one the person has left', async () => {
    const { terms } = await approve({});
    expect(terms.mock.calls[0]?.[0].where).toEqual({
      assignmentId: 'a',
      AND: [
        { OR: [{ effectiveFrom: null }, { effectiveFrom: { lte: day } }] },
        { OR: [{ effectiveTo: null }, { effectiveTo: { gt: day } }] },
      ],
    });
  });

  it('records nothing when the month was approved in the meantime', async () => {
    expect((await approve({}, 'APPROVED', 0)).appendAudit).not.toHaveBeenCalled();
  });

  it('leaves signatures alone when days are taken back or nothing was approved', async () => {
    const daysBack = { cancellation: true, removeFrom: '2026-12-02', removeTo: '2026-12-02' };
    for (const f of [await approve(daysBack), await approve({}, 'CANCELLED')]) {
      expect(f.update).not.toHaveBeenCalled();
    }
  });
});
