import {
  BookingSource,
  ClosingStatus,
  Role,
  TimeTypeCategory,
  WorkflowStatus,
  WorkflowType,
} from '@cueq/database';
import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../persistence/prisma.service.js';
import type { AuditHelper } from '../audit/public.js';
import type { AssignmentHelper, PersonHelper } from '../people/public.js';
import type { WorkflowRuntimePort } from '../../application/ports/workflow-runtime.port.js';
import { ClosingCorrectionHelper } from './closing-correction.helper.js';

const FULL_TIME = {
  weeklyHours: 40,
  dailyTargetHours: 8,
  workingDays: [1, 2, 3, 4, 5],
  holidayCalendar: { holidayDates: [], region: 'DE-NW' },
  effectiveFrom: null,
  effectiveTo: null,
};

describe('post-close appointment correction', () => {
  it('recalculates the selected appointment account from its bookings without drift', async () => {
    const workflowId = 'c00000000000000000000001';
    const personId = 'c00000000000000000000002';
    const assignmentId = 'c00000000000000000000003';
    const timeTypeId = 'c00000000000000000000004';
    const update = vi.fn(async () => undefined);
    const create = vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
      id: 'booking-1',
      ...data,
      source: BookingSource.CORRECTION,
      note: data.note as string,
    }));
    const appendAudit = vi.fn(async () => undefined);
    const enqueueDomainEvent = vi.fn();
    const tx = {
      $queryRaw: vi.fn(async () => [{ acquired: true }]),
      closingPeriod: {
        findUnique: vi.fn(async () => ({
          id: 'period-1',
          status: ClosingStatus.REVIEW,
          organizationUnitId: 'ou-1',
          periodStart: new Date('2026-03-01T00:00:00.000Z'),
          periodEnd: new Date('2026-03-31T23:59:59.000Z'),
        })),
      },
      workflowInstance: {
        findUnique: vi.fn(async () => ({
          id: workflowId,
          type: WorkflowType.POST_CLOSE_CORRECTION,
          status: WorkflowStatus.APPROVED,
          entityType: 'ClosingPeriod',
          entityId: 'period-1',
        })),
      },
      employmentTerm: { findMany: vi.fn(async () => [FULL_TIME]) },
      absence: { findMany: vi.fn(async () => [] as object[]) },
      timeType: {
        findUnique: vi.fn(async () => ({
          code: 'WORK',
          category: TimeTypeCategory.WORK,
          isActive: true,
        })),
      },
      booking: {
        findFirst: vi.fn(async () => null),
        create,
        // An earlier 20-minute correction plus the one created now: 40 minutes = 0.67 h,
        // where two increments of 0.3333 h stored at two decimals would give 0.66 h.
        findMany: vi.fn(async () => [
          {
            startTime: new Date('2026-03-09T08:00:00.000Z'),
            endTime: new Date('2026-03-09T08:20:00.000Z'),
          },
          {
            startTime: new Date('2026-03-10T08:00:00.000Z'),
            endTime: new Date('2026-03-10T08:20:00.000Z'),
          },
        ]),
      },
      timeAccount: {
        findMany: vi.fn(async () => [
          {
            id: 'account-a',
            periodStart: new Date('2026-03-01T00:00:00.000Z'),
            periodEnd: new Date('2026-03-31T23:59:59.000Z'),
            targetHours: { toNumber: () => 8 },
          },
        ]),
        update,
      },
    };
    const prisma = {
      $transaction: async (callback: (transaction: typeof tx) => unknown) => callback(tx),
    } as unknown as PrismaService;
    const helper = new ClosingCorrectionHelper(
      prisma,
      {
        personForUser: async () => ({ id: 'actor-1', organizationUnitId: 'ou-actor' }),
      } as unknown as PersonHelper,
      {
        resolveInterval: async () => ({
          assignment: { id: assignmentId },
          organizationUnitId: 'ou-1',
        }),
      } as unknown as AssignmentHelper,
      { appendAudit } as unknown as AuditHelper,
      {} as WorkflowRuntimePort,
      { enqueueDomainEvent } as never,
      {} as never,
      {} as never,
      { append: vi.fn() } as never,
    );

    const result = await helper.applyPostCloseBookingCorrection(
      { subject: 'actor', email: 'actor@example.test', role: Role.HR, claims: {} },
      'period-1',
      {
        workflowId,
        personId,
        assignmentId,
        timeTypeId,
        startTime: '2026-03-10T08:00:00.000Z',
        endTime: '2026-03-10T08:20:00.000Z',
        reason: 'Approved correction reason',
      },
    );

    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({ personId, assignmentId }),
    });
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith({
      where: { id: 'account-a' },
      data: { targetHours: 176, actualHours: 0.67, balance: -175.33 },
    });
    expect(appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        after: expect.objectContaining({ assignmentId }),
      }),
      tx,
    );
    expect(tx.booking.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          personId,
          assignmentId,
          startTime: { lt: new Date('2026-04-01T00:00:00.000Z') },
        }),
      }),
    );
    expect(enqueueDomainEvent).toHaveBeenCalledExactlyOnceWith(
      {
        eventType: 'booking.created',
        aggregateType: 'Booking',
        aggregateId: 'booking-1',
        payload: { personId, assignmentId, timeTypeCode: 'WORK', source: 'CORRECTION' },
      },
      tx,
    );
    expect(result).toMatchObject({ assignmentId, durationHours: 0.3333 });
  });
});

describe('post-close correction request', () => {
  it('reports why the request is rejected in readable text, not as [object Object]', async () => {
    const tx = {
      $queryRaw: vi.fn(async () => [{ acquired: true }]),
      closingPeriod: {
        findUnique: vi.fn(async () => ({
          id: 'period-1',
          status: ClosingStatus.REVIEW,
          organizationUnitId: 'ou-1',
        })),
      },
    };
    const prisma = {
      $transaction: async (callback: (transaction: typeof tx) => unknown) => callback(tx),
    } as unknown as PrismaService;
    const helper = new ClosingCorrectionHelper(
      prisma,
      {
        personForUser: async () => ({ id: 'actor-1', organizationUnitId: 'ou-actor' }),
      } as unknown as PersonHelper,
      {} as AssignmentHelper,
      {} as AuditHelper,
      {} as WorkflowRuntimePort,
      {} as never,
      {} as never,
      {} as never,
      { append: vi.fn() } as never,
    );

    const rejection = await helper
      .postCloseCorrection(
        { subject: 'actor', email: 'actor@example.test', role: Role.HR, claims: {} },
        'period-1',
      )
      .catch((error: unknown) => error);

    expect(rejection).toBeInstanceOf(BadRequestException);
    expect((rejection as BadRequestException).getResponse()).toMatchObject({
      message: 'Post-close correction is only valid for EXPORTED periods.',
    });
  });

  it('accepts a correction booking that ends exactly at the exclusive month end', async () => {
    const passedRangeCheck = new Error('range check passed');
    const tx = {
      closingPeriod: {
        findUnique: vi.fn(async () => ({
          id: 'period-1',
          status: ClosingStatus.REVIEW,
          periodStart: new Date('2026-10-01T00:00:00.000Z'),
          periodEnd: new Date('2026-10-31T23:59:59.000Z'),
        })),
      },
      workflowInstance: { findUnique: vi.fn(async () => Promise.reject(passedRangeCheck)) },
      timeType: { findUnique: vi.fn(async () => ({ code: 'WORK', isActive: true })) },
    };
    const helper = new ClosingCorrectionHelper(
      {} as PrismaService,
      {} as PersonHelper,
      { resolveInterval: vi.fn(async () => null) } as unknown as AssignmentHelper,
      {} as AuditHelper,
      {} as WorkflowRuntimePort,
      {} as never,
      {} as never,
      {} as never,
      { append: vi.fn() } as never,
    );
    const validate = (
      helper as unknown as {
        validateCorrectionRequest: (...args: unknown[]) => Promise<unknown>;
      }
    ).validateCorrectionRequest.bind(helper);

    await expect(
      validate(
        tx,
        'period-1',
        { workflowId: 'w', personId: 'p', timeTypeId: 't' },
        new Date('2026-10-31T16:00:00.000Z'),
        new Date('2026-11-01T00:00:00.000Z'),
      ),
    ).rejects.toBe(passedRangeCheck);
    await expect(
      validate(
        tx,
        'period-1',
        { workflowId: 'w', personId: 'p', timeTypeId: 't' },
        new Date('2026-10-31T16:00:00.000Z'),
        new Date('2026-11-01T00:00:01.000Z'),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('post-close absence correction', () => {
  const personId = 'c00000000000000000000002';
  const day = (date: string) => new Date(`${date}T00:00:00.000Z`);

  function correction(
    approverId: string,
    state: {
      status?: ClosingStatus;
      closedAt?: Date;
      createdAt?: Date;
      leadApprovedAt?: Date;
    } = {},
  ) {
    const update = vi.fn();
    const periodUpdate = vi.fn();
    const appendAudit = vi.fn();
    const tx = {
      $queryRaw: vi.fn(async () => [{ acquired: true }]),
      closingPeriod: {
        findUnique: vi.fn(async () => ({
          id: 'period-1',
          status: state.status ?? ClosingStatus.REVIEW,
          closedAt: state.closedAt ?? null,
          organizationUnitId: 'ou-1',
          periodStart: day('2026-03-01'),
          periodEnd: new Date('2026-03-31T23:59:59.000Z'),
          leadApprovedAt: state.leadApprovedAt ?? null,
        })),
        update: periodUpdate,
      },
      workflowInstance: {
        findUnique: vi.fn(async () => ({
          id: 'c00000000000000000000001',
          approverId,
          createdAt: state.createdAt ?? day('2026-04-10'),
          type: WorkflowType.POST_CLOSE_CORRECTION,
          status: WorkflowStatus.APPROVED,
          entityType: 'ClosingPeriod',
          entityId: 'period-1',
        })),
      },
      timeAccount: {
        findMany: vi.fn(async () => [
          {
            id: 'account',
            periodStart: day('2026-03-01'),
            periodEnd: new Date('2026-03-31T23:59:59.000Z'),
          },
        ]),
        update,
      },
      employmentTerm: {
        findMany: vi.fn(async () => [
          {
            weeklyHours: 40,
            dailyTargetHours: 8,
            workingDays: [1, 2, 3, 4, 5],
            holidayCalendar: { holidayDates: [], region: 'DE-NW' },
            effectiveFrom: null,
            effectiveTo: null,
          },
        ]),
      },
      // Two sick days of March, recorded by the correction.
      absence: {
        findMany: vi.fn(async () => [
          { type: 'SICK', startDate: day('2026-03-09'), endDate: day('2026-03-10') },
        ]),
      },
      booking: { findMany: vi.fn(async () => []) },
    };
    const correct = vi.fn(async (_tx, input) => {
      await input.checkDays([
        { organizationUnitId: 'ou-1', from: day('2026-03-09'), to: day('2026-03-10') },
      ]);
      return {
        absence: { id: 'absence-1', personId },
        assignmentId: 'assignment',
        from: day('2026-03-09'),
        to: day('2026-03-10'),
      };
    });
    const assertUnlocked = vi.fn();
    const helper = new ClosingCorrectionHelper(
      { $transaction: async (run: (client: typeof tx) => unknown) => run(tx) } as never,
      { personForUser: async () => ({ id: 'actor-1' }) } as never,
      {} as never,
      { appendAudit } as never,
      {} as never,
      {} as never,
      { correct } as never,
      { assertClosingPeriodUnlockedForRangeInTransaction: assertUnlocked } as never,
      { append: vi.fn() } as never,
    );
    const run = () =>
      helper.applyPostCloseAbsenceCorrection(
        { subject: 'a', email: 'a@example.test', role: Role.HR, claims: {} },
        'period-1',
        {
          workflowId: 'c00000000000000000000001',
          personId,
          reason: 'Sick note arrived late',
          change: {
            action: 'RECORD',
            type: 'SICK',
            startDate: '2026-03-09',
            endDate: '2026-03-10',
          },
        },
      );
    return { run, update, correct, assertUnlocked, periodUpdate, appendAudit };
  }

  it('recalculates target and balance of the affected account', async () => {
    const f = correction('approver');
    await f.run();
    // March 2026 has 22 working days; two are sick days.
    expect(f.update).toHaveBeenCalledWith({
      where: { id: 'account' },
      data: { targetHours: 160, actualHours: 0, balance: -160 },
    });
    expect(f.assertUnlocked).not.toHaveBeenCalled();
  });

  it('makes the lead sign again', async () => {
    const f = correction('approver', { leadApprovedAt: day('2026-04-02') });
    await f.run();
    expect(f.periodUpdate).toHaveBeenCalledWith({
      where: { id: 'period-1' },
      data: { leadApprovedAt: null, leadApprovedById: null, leadApprovalOverrideReason: null },
    });
    expect(f.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        after: expect.objectContaining({ leadSignatureCleared: true }),
      }),
      expect.anything(),
    );
  });

  it('is not approved by the person it concerns', async () => {
    const f = correction(personId);
    await expect(f.run()).rejects.toThrow('their own absence');
    expect(f.correct).not.toHaveBeenCalled();
  });

  it('changes nothing while the month is still exported', async () => {
    const f = correction('approver', { status: ClosingStatus.EXPORTED });
    await expect(f.run()).rejects.toMatchObject({ status: 400 });
    expect(f.correct).not.toHaveBeenCalled();
  });

  it('does not reuse the approval of an earlier correction round', async () => {
    const f = correction('approver', {
      createdAt: day('2026-04-10'),
      closedAt: day('2026-04-20'),
    });
    await expect(f.run()).rejects.toMatchObject({
      response: { code: 'CLOSING_CORRECTION_OUTDATED' },
    });
    expect(f.correct).not.toHaveBeenCalled();
  });
});

describe('asking for a post-close correction', () => {
  it('leaves the exported month as it is until someone approves', async () => {
    const update = vi.fn();
    const tx = {
      $queryRaw: vi.fn(async () => [{ acquired: true }]),
      closingPeriod: {
        findUnique: vi.fn(async () => ({ id: 'period-1', status: ClosingStatus.EXPORTED })),
        update,
      },
      workflowInstance: { create: vi.fn(async () => ({ id: 'workflow-1', dueAt: null })) },
    };
    const helper = new ClosingCorrectionHelper(
      { $transaction: async (run: (client: typeof tx) => unknown) => run(tx) } as never,
      { personForUser: async () => ({ id: 'actor-1', role: Role.HR }) } as never,
      {} as never,
      { appendAudit: vi.fn() } as never,
      { buildWorkflowAssignment: async () => ({ approverId: 'hr-2' }) } as never,
      {} as never,
      {} as never,
      {} as never,
      { append: vi.fn() } as never,
    );

    await helper.postCloseCorrection(
      { subject: 'a', email: 'a@example.test', role: Role.HR, claims: {} },
      'period-1',
      'A booking is missing',
    );

    expect(update).not.toHaveBeenCalled();
  });
});

describe('post-close correction of an existing booking', () => {
  const ids = {
    workflowId: 'c00000000000000000000001',
    personId: 'c00000000000000000000002',
    assignmentId: 'c00000000000000000000003',
    bookingId: 'c00000000000000000000005',
  };
  const at = (time: string) => new Date(`2026-03-${time}:00.000Z`);
  const hours = (start: string, end: string) => ({ startTime: at(start), endTime: at(end) });

  function fixture(
    allocatedMinutes = 0,
    state: {
      period?: object;
      approverId?: string;
      actorId?: string;
      sick?: string;
      callOut?: boolean;
    } = {},
  ) {
    const stored = {
      id: ids.bookingId,
      personId: ids.personId,
      assignmentId: ids.assignmentId,
      timeTypeId: 'work',
      ...hours('10T07:00', '10T17:00'),
      source: BookingSource.WEB,
      note: null,
      timeType: state.callOut
        ? { code: 'DEPLOYMENT', category: TimeTypeCategory.DEPLOYMENT }
        : { code: 'WORK', category: TimeTypeCategory.WORK },
    };
    const callOut = { id: 'call-out', ...hours('10T07:00', '10T17:00') };
    let booking: typeof stored | null = stored;
    const accountUpdate = vi.fn();
    const appendAudit = vi.fn();
    const periodUpdate = vi.fn();
    const tx = {
      $queryRaw: vi.fn(async () => [{ acquired: true }]),
      closingPeriod: {
        findUnique: async () => ({
          id: 'period-1',
          status: ClosingStatus.REVIEW,
          organizationUnitId: 'ou-1',
          periodStart: new Date('2026-03-01T00:00:00.000Z'),
          periodEnd: new Date('2026-03-31T23:59:59.000Z'),
          closedAt: null,
          ...state.period,
        }),
        update: periodUpdate,
      },
      employmentTerm: { findMany: async () => [FULL_TIME] },
      timeType: { findUnique: async () => ({ code: 'WORK', isActive: true }) },
      onCallDeployment: {
        findFirst: vi.fn().mockResolvedValueOnce(callOut).mockResolvedValue(null),
        update: vi.fn(),
        delete: vi.fn(),
      },
      absence: {
        findMany: async () =>
          state.sick
            ? [{ type: 'SICK', startDate: new Date(state.sick), endDate: new Date(state.sick) }]
            : [],
      },
      workflowInstance: {
        findUnique: async () => ({
          id: ids.workflowId,
          type: WorkflowType.POST_CLOSE_CORRECTION,
          status: WorkflowStatus.APPROVED,
          entityType: 'ClosingPeriod',
          entityId: 'period-1',
          createdAt: at('31T12:00'),
          approverId: state.approverId,
        }),
      },
      booking: {
        findUnique: async () => booking,
        findFirst: async () => null,
        findMany: async () => (booking ? [booking] : []),
        update: async ({ data }: { data: Partial<typeof stored> }) =>
          (booking = { ...stored, ...data }),
        delete: vi.fn(async () => {
          booking = null;
        }),
      },
      projectTimeAllocation: {
        aggregate: async () => ({ _sum: { minutes: allocatedMinutes } }),
        deleteMany: vi.fn(),
      },
      timeAccount: {
        findMany: async () => [
          {
            id: 'account',
            periodStart: new Date('2026-03-01T00:00:00.000Z'),
            periodEnd: new Date('2026-03-31T23:59:59.000Z'),
            targetHours: { toNumber: () => 160 },
          },
        ],
        update: accountUpdate,
      },
    };
    const helper = new ClosingCorrectionHelper(
      { $transaction: async (run: (client: typeof tx) => unknown) => run(tx) } as never,
      { personForUser: async () => ({ id: state.actorId ?? 'actor-1' }) } as never,
      { resolveInterval: async () => ({ organizationUnitId: 'ou-1' }) } as never,
      { appendAudit } as never,
      {} as never,
      { enqueueDomainEvent: vi.fn() } as never,
      {} as never,
      {} as never,
      { append: vi.fn() } as never,
    );
    const run = (change: Record<string, unknown>) =>
      helper.applyPostCloseBookingCorrection(
        { subject: 'a', email: 'a@example.test', role: Role.HR, claims: {} },
        'period-1',
        {
          workflowId: ids.workflowId,
          personId: ids.personId,
          bookingId: ids.bookingId,
          reason: 'The clock-out was entered too late',
          ...change,
        },
      );
    return { run, tx, accountUpdate, appendAudit, periodUpdate };
  }

  it('shortens a booking of 10 hours to 8 and keeps both versions in the audit', async () => {
    const f = fixture();
    await f.run({ startTime: '2026-03-10T07:00:00.000Z', endTime: '2026-03-10T15:00:00.000Z' });
    expect(f.accountUpdate).toHaveBeenLastCalledWith({
      where: { id: 'account' },
      data: { targetHours: 176, actualHours: 8, balance: -168 },
    });
    expect(f.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        before: expect.objectContaining({ endTime: '2026-03-10T17:00:00.000Z' }),
        after: expect.objectContaining({ endTime: '2026-03-10T15:00:00.000Z' }),
      }),
      f.tx,
    );
  });

  it('cancels a booking that never happened', async () => {
    const f = fixture();
    await expect(f.run({ cancel: true })).resolves.toMatchObject({ cancelled: true });
    expect(f.tx.booking.delete).toHaveBeenCalledWith({ where: { id: ids.bookingId } });
    expect(f.accountUpdate).toHaveBeenLastCalledWith({
      where: { id: 'account' },
      data: { targetHours: 176, actualHours: 0, balance: -176 },
    });
  });

  it('keeps a booking whose hours are still allocated to a project', async () => {
    const f = fixture(60);
    await expect(f.run({ cancel: true })).rejects.toMatchObject({
      response: { code: 'CLOSING_CORRECTION_BOOKING_ALLOCATED' },
    });
    expect(f.tx.booking.delete).not.toHaveBeenCalled();
  });

  const shorter = { startTime: '2026-03-10T07:00:00.000Z', endTime: '2026-03-10T15:00:00.000Z' };
  const signed = {
    leadApprovedAt: at('04T08:00'),
    leadApprovedById: 'lead',
    leadApprovalOverrideReason: null,
  };

  it.each([
    ['change', shorter],
    ['cancellation', { cancel: true }],
  ])('makes the lead sign again after a %s', async (_name, change) => {
    const f = fixture(0, { period: signed });
    await f.run(change);
    expect(f.periodUpdate).toHaveBeenCalledWith({
      where: { id: 'period-1' },
      data: { leadApprovedAt: null, leadApprovedById: null, leadApprovalOverrideReason: null },
    });
    expect(f.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        after: expect.objectContaining({ leadSignatureCleared: true }),
      }),
      f.tx,
    );
  });

  it('moves or removes the call-out the booking belongs to', async () => {
    const moved = fixture(0, { callOut: true });
    await moved.run(shorter);
    const times = { startTime: new Date(shorter.startTime), endTime: new Date(shorter.endTime) };
    expect(moved.tx.onCallDeployment.update).toHaveBeenCalledWith({
      where: { id: 'call-out' },
      data: times,
    });
    expect(moved.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        after: expect.objectContaining({
          callOut: expect.objectContaining({ deploymentId: 'call-out', after: shorter }),
        }),
      }),
      moved.tx,
    );

    const cancelled = fixture(0, { callOut: true });
    await cancelled.run({ cancel: true });
    expect(cancelled.tx.onCallDeployment.delete).toHaveBeenCalledWith({
      where: { id: 'call-out' },
    });
  });

  it('leaves an unsigned month as it is', async () => {
    const f = fixture();
    await f.run(shorter);
    expect(f.periodUpdate).not.toHaveBeenCalled();
  });

  it.each([
    ['about their own booking', { actorId: ids.personId }, 'your own bookings'],
    ['approved by the person it concerns', { approverId: ids.personId }, 'their own bookings'],
  ])('refuses a correction %s', async (_name, state, message) => {
    const f = fixture(0, state);
    await expect(f.run(shorter)).rejects.toMatchObject({
      status: 403,
      message: expect.stringContaining(message),
      response: { code: 'CLOSING_CORRECTION_OWN_RECORD' },
    });
    await expect(
      f.run({ bookingId: undefined, timeTypeId: ids.workflowId, ...shorter }),
    ).rejects.toMatchObject({ status: 403 });
    expect(f.accountUpdate).not.toHaveBeenCalled();
  });

  it('lets a sick day owe what is now worked on it', async () => {
    const f = fixture(0, { sick: '2026-03-10T00:00:00.000Z' });
    await f.run(shorter);
    // 21 other working days at 8 h, and the 8 h worked on the sick day.
    expect(f.accountUpdate).toHaveBeenLastCalledWith({
      where: { id: 'account' },
      data: { targetHours: 176, actualHours: 8, balance: -168 },
    });
    await f.run({ startTime: '2026-03-10T07:00:00.000Z', endTime: '2026-03-10T11:00:00.000Z' });
    expect(f.accountUpdate).toHaveBeenLastCalledWith({
      where: { id: 'account' },
      data: { targetHours: 172, actualHours: 4, balance: -168 },
    });
  });
});

describe('post-close correction up to the end of the month', () => {
  it('books a shift that ends exactly at midnight of the last day', async () => {
    const accountUpdate = vi.fn();
    const periodEnd = new Date('2026-03-31T23:59:59.000Z');
    const accounts = [
      {
        id: 'account',
        periodStart: new Date('2026-03-01T00:00:00.000Z'),
        periodEnd,
        targetHours: { toNumber: () => 8 },
      },
    ];
    const tx = {
      $queryRaw: vi.fn(async () => [{ acquired: true }]),
      closingPeriod: {
        findUnique: async () => ({
          id: 'period-1',
          status: ClosingStatus.REVIEW,
          periodStart: new Date('2026-03-01T00:00:00.000Z'),
          periodEnd,
          closedAt: null,
        }),
      },
      workflowInstance: {
        findUnique: async () => ({
          type: WorkflowType.POST_CLOSE_CORRECTION,
          status: WorkflowStatus.APPROVED,
          entityType: 'ClosingPeriod',
          entityId: 'period-1',
        }),
      },
      timeType: {
        findUnique: async () => ({
          code: 'WORK',
          category: TimeTypeCategory.WORK,
          isActive: true,
        }),
      },
      booking: {
        findFirst: async () => null,
        create: async ({ data }: { data: object }) => ({ id: 'booking-1', ...data }),
        findMany: async () => [],
      },
      employmentTerm: { findMany: async () => [FULL_TIME] },
      absence: { findMany: async () => [] },
      timeAccount: {
        // Like the database: only accounts that reach the requested end.
        findMany: async ({ where }: { where: { periodEnd: { gte: Date } } }) =>
          accounts.filter((account) => account.periodEnd >= where.periodEnd.gte),
        update: accountUpdate,
      },
    };
    const helper = new ClosingCorrectionHelper(
      { $transaction: async (run: (client: typeof tx) => unknown) => run(tx) } as never,
      { personForUser: async () => ({ id: 'actor-1' }) } as never,
      {
        resolveInterval: async () => ({
          assignment: { id: 'assignment' },
          organizationUnitId: 'ou-1',
        }),
      } as never,
      { appendAudit: vi.fn() } as never,
      {} as never,
      { enqueueDomainEvent: vi.fn() } as never,
      {} as never,
      {} as never,
      { append: vi.fn() } as never,
    );

    await helper.applyPostCloseBookingCorrection(
      { subject: 'a', email: 'a@example.test', role: Role.HR, claims: {} },
      'period-1',
      {
        workflowId: 'c00000000000000000000001',
        personId: 'c00000000000000000000002',
        timeTypeId: 'c00000000000000000000004',
        startTime: '2026-03-31T18:00:00.000Z',
        endTime: '2026-04-01T00:00:00.000Z',
        reason: 'Late shift was not recorded',
      },
    );

    expect(accountUpdate).toHaveBeenCalledTimes(1);
  });
});

describe('accounts recalculated after a correction from 2027 on', () => {
  it('counts the bookings between Berlin midnights', async () => {
    const findBookings = vi.fn(async () => []);
    const tx = {
      timeAccount: {
        findMany: async () => [
          {
            id: 'account',
            periodStart: new Date('2027-07-01T00:00:00.000Z'),
            periodEnd: new Date('2027-07-31T23:59:59.000Z'),
          },
        ],
        update: vi.fn(),
      },
      employmentTerm: { findMany: async () => [] },
      absence: { findMany: async () => [] },
      booking: { findMany: findBookings },
    };
    const helper = new ClosingCorrectionHelper(
      ...(Array.from({ length: 9 }, () => ({})) as ConstructorParameters<
        typeof ClosingCorrectionHelper
      >),
    );
    const day = new Date('2027-07-05T00:00:00.000Z');
    await (
      helper as unknown as { recalculateAccounts: (...args: unknown[]) => Promise<unknown> }
    ).recalculateAccounts(tx, {
      absence: { personId: 'p' },
      personId: 'p',
      assignmentId: 'a',
      from: day,
      to: day,
    });
    for (const [query] of findBookings.mock.calls as unknown as Array<[object]>) {
      expect(query).toMatchObject({
        where: {
          endTime: { gt: new Date('2027-06-30T22:00:00.000Z') },
          startTime: { lt: new Date('2027-07-31T22:00:00.000Z') },
        },
      });
    }
    expect(findBookings).toHaveBeenCalledTimes(2);
  });
});
