import { AbsenceStatus, WorkflowType } from '@cueq/database';
import { describe, expect, it, vi } from 'vitest';
import type { WorkflowEffectInput } from '../../application/ports/workflow-side-effects.port.js';
import { WorkflowAbsenceEffectsService } from './workflow-absence-effects.service.js';

const ids = {
  actor: 'c00000000000000000000001',
  absence: 'c00000000000000000000002',
  workflow: 'c00000000000000000000003',
  assignment: 'c00000000000000000000004',
};

function input(tx: object, action: WorkflowEffectInput['action'] = 'APPROVE'): WorkflowEffectInput {
  return {
    actorId: ids.actor,
    action,
    decision: {
      id: ids.workflow,
      assignmentId: ids.assignment,
      type: WorkflowType.LEAVE_REQUEST,
      entityType: 'Absence',
      entityId: ids.absence,
      requestPayload: {},
    },
    reason: 'Approved by the responsible lead.',
    tx: tx as WorkflowEffectInput['tx'],
  };
}

describe('WorkflowAbsenceEffectsService', () => {
  it('updates the absence and records its audit entry using the supplied transaction', async () => {
    const audit = { appendAudit: vi.fn().mockResolvedValue(undefined) };
    const tx = {
      absence: {
        findUnique: vi.fn().mockResolvedValue({
          status: AbsenceStatus.REQUESTED,
          assignmentId: ids.assignment,
          type: 'ANNUAL_LEAVE',
          startDate: new Date('2026-03-02T00:00:00.000Z'),
          endDate: new Date('2026-03-02T00:00:00.000Z'),
        }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const service = new WorkflowAbsenceEffectsService(audit as never, { append: vi.fn() });

    await service.applyWorkflowEffect(input(tx));

    expect(tx.absence.updateMany).toHaveBeenCalledWith({
      where: {
        id: ids.absence,
        assignmentId: ids.assignment,
        status: AbsenceStatus.REQUESTED,
      },
      data: { status: AbsenceStatus.APPROVED },
    });
    expect(audit.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'ABSENCE_APPROVED',
        before: { status: AbsenceStatus.REQUESTED },
        after: { status: AbsenceStatus.APPROVED },
      }),
      tx,
    );
  });

  it('does not audit a workflow whose guarded mutation no longer applies', async () => {
    const audit = { appendAudit: vi.fn() };
    const tx = {
      absence: {
        findUnique: vi.fn().mockResolvedValue({
          status: AbsenceStatus.APPROVED,
          assignmentId: ids.assignment,
        }),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
    };
    const service = new WorkflowAbsenceEffectsService(audit as never, { append: vi.fn() });

    await service.applyWorkflowEffect(input(tx, 'REJECT'));

    expect(tx.absence.updateMany).toHaveBeenCalledWith({
      where: {
        id: ids.absence,
        assignmentId: ids.assignment,
        status: AbsenceStatus.REQUESTED,
      },
      data: { status: AbsenceStatus.REJECTED },
    });
    expect(audit.appendAudit).not.toHaveBeenCalled();
  });
});
