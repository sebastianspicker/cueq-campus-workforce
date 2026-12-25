import { AbsenceStatus, WorkflowStatus } from '@cueq/database';
import { describe, expect, it, vi } from 'vitest';
import { removeAbsenceDays } from './absence-cancel.writer.js';

describe('removeAbsenceDays', () => {
  it('cancels the whole absence, keeps the approver and records the cancelling actor', async () => {
    const absence = {
      id: 'absence-1',
      personId: 'person-1',
      assignmentId: 'assignment-1',
      status: AbsenceStatus.APPROVED,
      startDate: new Date('2026-03-02T00:00:00.000Z'),
      endDate: new Date('2026-03-03T00:00:00.000Z'),
    };
    const tx = {
      absence: {
        update: vi.fn().mockResolvedValue({ ...absence, status: AbsenceStatus.CANCELLED }),
      },
      workflowInstance: {
        findMany: vi
          .fn()
          .mockResolvedValue([
            { id: 'w', status: WorkflowStatus.APPROVED, decisionReason: 'ok', requestPayload: {} },
          ]),
        update: vi.fn(),
      },
    };
    const auditHelper = { appendAudit: vi.fn().mockResolvedValue(undefined) };

    await removeAbsenceDays(tx as never, {
      actorId: 'actor-1',
      absence: absence as never,
      from: absence.startDate,
      to: absence.endDate,
      note: 'absence cancelled by HR',
      auditHelper,
    });

    const { data } = tx.workflowInstance.update.mock.calls[0]![0] as {
      data: Record<string, unknown>;
    };
    expect(data).toMatchObject({
      status: WorkflowStatus.CANCELLED,
      decisionReason: 'ok; absence cancelled by HR',
    });
    expect(data).not.toHaveProperty('approverId');
    expect(auditHelper.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'ABSENCE_CANCELLED',
        after: expect.objectContaining({ cancelledBy: 'actor-1' }),
      }),
      tx,
    );
  });
});
