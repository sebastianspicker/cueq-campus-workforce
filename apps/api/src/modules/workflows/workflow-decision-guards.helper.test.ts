import { Role, WorkflowType } from '@cueq/database';
import { describe, expect, it, vi } from 'vitest';
import { prepareDecisionGuards } from './workflow-decision-guards.helper.js';
import type { WorkflowDecisionGuardContext } from './workflow-decision-guards.helper.js';

const ids = {
  actor: 'c00000000000000000000001',
  booking: 'c00000000000000000000002',
  person: 'c00000000000000000000003',
  workflow: 'c00000000000000000000005',
  assignment: 'c00000000000000000000007',
  organizationUnit: 'c00000000000000000000008',
};
const booking = {
  personId: ids.person,
  assignmentId: ids.assignment,
  startTime: new Date('2026-10-01T08:00:00.000Z'),
  endTime: new Date('2026-10-01T12:00:00.000Z'),
};

describe('prepareDecisionGuards', () => {
  it('guards a booking-correction approval from the payload as stored at creation', async () => {
    // Same shape as WorkflowCreationHelper.createBookingCorrection stores: no reason field.
    const requestPayload = {
      bookingId: ids.booking,
      assignmentId: ids.assignment,
      startTime: '2026-10-01T07:30:00.000Z',
    };
    const tx = {
      workflowInstance: {
        findUnique: vi.fn().mockResolvedValue({
          assignmentId: ids.assignment,
          type: WorkflowType.BOOKING_CORRECTION,
          entityType: 'Booking',
          entityId: ids.booking,
          requestPayload,
        }),
      },
      booking: { findUnique: vi.fn().mockResolvedValue(booking) },
      $queryRaw: vi.fn().mockResolvedValue([{ acquired: true }]),
    };
    const closingLockHelper = {
      assertClosingPeriodUnlockedForRangeInTransaction: vi.fn().mockResolvedValue(undefined),
    };
    const assignmentHelper = {
      resolveInterval: vi.fn().mockResolvedValue({ organizationUnitId: ids.organizationUnit }),
      assertUnchanged: vi.fn().mockResolvedValue(undefined),
    };
    const recordBlockedAttempt = vi.fn();

    const attempt = await prepareDecisionGuards({
      tx: tx as unknown as WorkflowDecisionGuardContext['tx'],
      workflowId: ids.workflow,
      requestedAction: 'APPROVE',
      actorId: ids.actor,
      actorRole: Role.HR,
      closingLockHelper,
      assignmentHelper:
        assignmentHelper as unknown as WorkflowDecisionGuardContext['assignmentHelper'],
      recordBlockedAttempt,
    });

    expect(attempt).toEqual(
      expect.objectContaining({ entityType: 'Booking', entityId: ids.booking }),
    );
    expect(closingLockHelper.assertClosingPeriodUnlockedForRangeInTransaction).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationUnitId: ids.organizationUnit,
        from: new Date('2026-10-01T07:30:00.000Z'),
      }),
      tx,
    );
  });
});

describe('a leave request whose month is locked', () => {
  const guard = (
    requestedAction: string,
    status: string,
    { actorRole = Role.HR as Role, requestPayload = {} } = {},
  ) => {
    const assertUnlocked = vi.fn().mockRejectedValue(new Error('locked'));
    const tx = {
      workflowInstance: {
        findUnique: vi.fn().mockResolvedValue({
          assignmentId: ids.assignment,
          type: WorkflowType.LEAVE_REQUEST,
          entityType: 'Absence',
          entityId: ids.booking,
          requestPayload,
        }),
      },
      absence: {
        findUnique: vi.fn().mockResolvedValue({
          personId: ids.person,
          assignmentId: ids.assignment,
          status,
          startDate: new Date('2026-11-30T00:00:00.000Z'),
          endDate: new Date('2026-11-30T00:00:00.000Z'),
        }),
      },
      $queryRaw: vi.fn().mockResolvedValue([{ acquired: true }]),
    };
    return {
      tx,
      assertUnlocked,
      result: prepareDecisionGuards({
        tx: tx as unknown as WorkflowDecisionGuardContext['tx'],
        workflowId: ids.workflow,
        requestedAction,
        actorId: ids.actor,
        actorRole,
        closingLockHelper: { assertClosingPeriodUnlockedForRangeInTransaction: assertUnlocked },
        assignmentHelper: {
          resolveInterval: vi.fn().mockResolvedValue({ organizationUnitId: 'unit' }),
          assertUnchanged: vi.fn(),
        } as unknown as WorkflowDecisionGuardContext['assignmentHelper'],
        recordBlockedAttempt: vi.fn(),
      }),
    };
  };

  it('can still be rejected and withdrawn, under the person lock', async () => {
    for (const action of ['REJECT', 'CANCEL']) {
      const { tx, result } = guard(action, 'REQUESTED');
      await expect(result).resolves.toBeNull();
      expect(tx.$queryRaw).toHaveBeenCalled();
    }
  });

  it('is still approved under the closing lock, and an approved absence stays protected', async () => {
    await expect(guard('APPROVE', 'REQUESTED').result).rejects.toThrow('locked');
    await expect(guard('CANCEL', 'APPROVED').result).rejects.toThrow('locked');
  });

  const daysBack = {
    cancellation: true,
    removeFrom: '2026-11-30',
    removeTo: '2026-11-30',
  };
  it.each([
    ['HR approving a request', 'APPROVE', 'REQUESTED', {}, true],
    ['an administrator', 'APPROVE', 'REQUESTED', { actorRole: Role.ADMIN }, true],
    ['the lead', 'APPROVE', 'REQUESTED', { actorRole: Role.TEAM_LEAD }, false],
    ['days taken back', 'APPROVE', 'APPROVED', { requestPayload: daysBack }, false],
  ])(
    'opens the first review only to HR approving leave: %s',
    async (_, action, status, by, open) => {
      const { assertUnlocked, result } = guard(action, status, by);
      await expect(result).rejects.toThrow('locked');
      expect(Boolean(assertUnlocked.mock.calls[0]?.[0].allowFirstReview)).toBe(open);
    },
  );
});

describe('approving overtime of a month with a change of terms', () => {
  it('takes the unit of the last day, as the request did', async () => {
    const tx = {
      workflowInstance: {
        findUnique: vi.fn().mockResolvedValue({
          assignmentId: ids.assignment,
          type: WorkflowType.OVERTIME_APPROVAL,
          entityType: 'EmploymentAssignment',
          entityId: ids.assignment,
          requestPayload: {
            personId: ids.person,
            periodStart: '2026-10-01T00:00:00.000Z',
            periodEnd: '2026-10-31T23:59:59.000Z',
            overtimeHours: 2,
            reason: 'Exam supervision ran late',
          },
        }),
      },
      $queryRaw: vi.fn().mockResolvedValue([{ acquired: true }]),
    };
    const assignmentHelper = {
      // The terms changed on the 16th, so the month as a whole has no single set of them.
      resolveInterval: vi.fn(async (_person: string, _from: Date, to?: Date) => {
        if (to) throw new Error('INCOMPATIBLE_TERMS');
        return { organizationUnitId: ids.organizationUnit };
      }),
      selectAssignment: vi.fn().mockResolvedValue({ id: ids.assignment }),
      assertUnchanged: vi.fn(async (_tx, _expected, _from: Date, to?: Date) => {
        if (to) throw new Error('INCOMPATIBLE_TERMS');
      }),
    };

    await expect(
      prepareDecisionGuards({
        tx: tx as unknown as WorkflowDecisionGuardContext['tx'],
        workflowId: ids.workflow,
        requestedAction: 'APPROVE',
        actorId: ids.actor,
        actorRole: Role.TEAM_LEAD,
        closingLockHelper: { assertClosingPeriodUnlockedForRangeInTransaction: vi.fn() },
        assignmentHelper:
          assignmentHelper as unknown as WorkflowDecisionGuardContext['assignmentHelper'],
        recordBlockedAttempt: vi.fn(),
      }),
    ).resolves.toMatchObject({ attemptedAction: 'WORKFLOW_OVERTIME_APPROVE' });
  });
});
