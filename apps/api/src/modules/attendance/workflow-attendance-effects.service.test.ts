import { BadRequestException } from '@nestjs/common';
import { WorkflowType } from '@cueq/database';
import { describe, expect, it, vi } from 'vitest';
import type { WorkflowEffectInput } from '../../application/ports/workflow-side-effects.port.js';
import { WorkflowAttendanceEffectsService } from './workflow-attendance-effects.service.js';

const ids = {
  actor: 'c00000000000000000000001',
  booking: 'c00000000000000000000002',
  person: 'c00000000000000000000003',
  timeType: 'c00000000000000000000004',
  workflow: 'c00000000000000000000005',
  account: 'c00000000000000000000006',
  assignment: 'c00000000000000000000007',
};
const startTime = new Date('2026-08-20T08:00:00.000Z');
const endTime = new Date('2026-08-20T12:00:00.000Z');

function input(tx: object, decision: WorkflowEffectInput['decision']): WorkflowEffectInput {
  return {
    actorId: ids.actor,
    action: 'APPROVE',
    decision,
    reason: 'The requested correction has been checked.',
    tx: tx as WorkflowEffectInput['tx'],
  };
}

describe('WorkflowAttendanceEffectsService', () => {
  it('writes an approved missing booking with its request, and only on approval', async () => {
    const audit = { appendAudit: vi.fn() };
    const outbox = { enqueueDomainEvent: vi.fn() };
    const create = vi.fn(async ({ data }) => ({
      ...data,
      id: ids.booking,
      timeType: { code: 'WORK' },
    }));
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ acquired: true }]),
      booking: { findFirst: vi.fn().mockResolvedValue(null), create },
      absence: { findMany: vi.fn().mockResolvedValue([]) },
      timeType: { findUnique: vi.fn().mockResolvedValue({ isActive: true }) },
    };
    const resolved = { assignment: { id: ids.assignment } };
    const service = new WorkflowAttendanceEffectsService(
      audit as never,
      outbox as never,
      { resolveInterval: async () => resolved, assertUnchanged: async () => resolved } as never,
    );
    const decision = {
      id: ids.workflow,
      assignmentId: ids.assignment,
      type: WorkflowType.BOOKING_CORRECTION,
      entityType: 'EmploymentAssignment',
      entityId: ids.assignment,
      requestPayload: {
        personId: ids.person,
        assignmentId: ids.assignment,
        timeTypeId: ids.timeType,
        startTime: startTime.toISOString(),
        endTime: endTime.toISOString(),
      },
    };

    await service.applyWorkflowEffect({ ...input(tx, decision), action: 'REJECT' });
    expect(create).not.toHaveBeenCalled();

    await service.applyWorkflowEffect(input(tx, decision));
    expect(create.mock.calls[0]?.[0].data).toMatchObject({
      personId: ids.person,
      assignmentId: ids.assignment,
      startTime,
      endTime,
      source: 'MANUAL',
    });
    expect(audit.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: ids.actor,
        action: 'BOOKING_CREATED',
        after: expect.objectContaining({ workflowId: ids.workflow }),
      }),
      tx,
    );
  });

  it.each([
    ['onto a day of approved leave', [{ type: 'ANNUAL_LEAVE' }], true, {}, 'ABSENCE_CONFLICT'],
    [
      'under a switched-off time type',
      [],
      false,
      { timeTypeId: ids.account },
      'TIME_TYPE_INACTIVE',
    ],
  ])('does not correct a booking %s', async (_name, absences, isActive, change, code) => {
    const update = vi.fn();
    const tx = {
      projectTimeAllocation: { aggregate: vi.fn().mockResolvedValue({ _sum: { minutes: 0 } }) },
      absence: {
        findMany: vi.fn(async () =>
          absences.map((absence) => ({ ...absence, assignmentId: ids.assignment })),
        ),
      },
      timeType: { findUnique: vi.fn().mockResolvedValue({ isActive }) },
      booking: {
        findUnique: vi.fn().mockResolvedValue({
          id: ids.booking,
          personId: ids.person,
          assignmentId: ids.assignment,
          timeTypeId: ids.timeType,
          timeType: { category: 'WORK' },
          startTime,
          endTime,
        }),
        findFirst: vi.fn().mockResolvedValue(null),
        update,
      },
    };
    const service = new WorkflowAttendanceEffectsService({} as never, {} as never, {} as never);

    await expect(
      service.applyWorkflowEffect(
        input(tx, {
          id: ids.workflow,
          assignmentId: ids.assignment,
          type: WorkflowType.BOOKING_CORRECTION,
          entityType: 'Booking',
          entityId: ids.booking,
          requestPayload: {
            bookingId: ids.booking,
            startTime: '2026-08-21T08:00:00.000Z',
            endTime: '2026-08-21T12:00:00.000Z',
            ...change,
          },
        }),
      ),
    ).rejects.toMatchObject({ response: { code } });
    expect(update).not.toHaveBeenCalled();
    expect(tx.absence.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [
            {
              startDate: { lte: new Date('2026-08-21') },
              endDate: { gte: new Date('2026-08-21') },
            },
          ],
        }),
      }),
    );
  });

  it('applies an approved booking correction from its stored payload, which has no reason', async () => {
    const outbox = { enqueueDomainEvent: vi.fn() };
    const audit = { appendAudit: vi.fn().mockResolvedValue(undefined) };
    const booking = {
      id: ids.booking,
      personId: ids.person,
      assignmentId: ids.assignment,
      timeTypeId: ids.timeType,
      startTime,
      endTime,
      source: 'WEB',
      timeType: { code: 'WORK', category: 'WORK' },
    };
    const tx = {
      projectTimeAllocation: { aggregate: vi.fn().mockResolvedValue({ _sum: { minutes: 0 } }) },
      absence: { findMany: vi.fn().mockResolvedValue([]) },
      booking: {
        findUnique: vi.fn().mockResolvedValue(booking),
        findFirst: vi.fn().mockResolvedValue(null),
        update: vi
          .fn()
          .mockResolvedValue({ ...booking, endTime: new Date('2026-08-20T13:00:00.000Z') }),
      },
    };
    const service = new WorkflowAttendanceEffectsService(
      audit as never,
      outbox as never,
      {} as never,
    );

    await service.applyWorkflowEffect(
      input(tx, {
        id: ids.workflow,
        assignmentId: ids.assignment,
        type: WorkflowType.BOOKING_CORRECTION,
        entityType: 'Booking',
        entityId: ids.booking,
        requestPayload: {
          bookingId: ids.booking,
          assignmentId: ids.assignment,
          endTime: '2026-08-20T13:00:00.000Z',
        },
      }),
    );

    expect(tx.booking.update).toHaveBeenCalledWith({
      where: { id: ids.booking },
      data: {
        startTime,
        endTime: new Date('2026-08-20T13:00:00.000Z'),
        timeTypeId: ids.timeType,
      },
      include: { timeType: { select: { code: true, category: true } } },
    });
    expect(outbox.enqueueDomainEvent).toHaveBeenCalledExactlyOnceWith(
      {
        eventType: 'booking.updated',
        aggregateType: 'Booking',
        aggregateId: ids.booking,
        payload: {
          personId: ids.person,
          assignmentId: ids.assignment,
          timeTypeCode: 'WORK',
          source: 'WEB',
          workflowId: ids.workflow,
        },
      },
      tx,
    );
    expect(audit.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'BOOKING_UPDATED', entityId: ids.booking }),
      tx,
    );
  });

  it('rejects a booking-correction payload that targets a different booking before mutation', async () => {
    const outbox = { enqueueDomainEvent: vi.fn() };
    const audit = { appendAudit: vi.fn() };
    const tx = { booking: { findUnique: vi.fn(), findFirst: vi.fn(), update: vi.fn() } };
    const service = new WorkflowAttendanceEffectsService(
      audit as never,
      outbox as never,
      {} as never,
    );

    await expect(
      service.applyWorkflowEffect(
        input(tx, {
          id: ids.workflow,
          assignmentId: ids.assignment,
          type: WorkflowType.BOOKING_CORRECTION,
          entityType: 'Booking',
          entityId: ids.booking,
          requestPayload: {
            bookingId: ids.account,
          },
        }),
      ),
    ).rejects.toThrow(BadRequestException);
    expect(tx.booking.findUnique).not.toHaveBeenCalled();
    expect(tx.booking.update).not.toHaveBeenCalled();
  });

  it('updates the matching time account for an approved overtime workflow', async () => {
    const outbox = { enqueueDomainEvent: vi.fn() };
    const audit = { appendAudit: vi.fn().mockResolvedValue(undefined) };
    const tx = {
      timeAccount: {
        findFirst: vi.fn().mockResolvedValue({ id: ids.account, overtimeHours: 1.25 }),
        update: vi.fn().mockResolvedValue({ id: ids.account, overtimeHours: 3.5 }),
      },
    };
    const service = new WorkflowAttendanceEffectsService(
      audit as never,
      outbox as never,
      {} as never,
    );

    await service.applyWorkflowEffect(
      input(tx, {
        id: ids.workflow,
        assignmentId: ids.assignment,
        type: WorkflowType.OVERTIME_APPROVAL,
        entityType: 'TimeAccount',
        entityId: ids.account,
        requestPayload: {
          personId: ids.person,
          assignmentId: ids.assignment,
          periodStart: '2026-08-01T00:00:00.000Z',
          periodEnd: '2026-08-31T23:59:59.000Z',
          overtimeHours: 2.25,
          reason: 'Approved overtime for the August closing period.',
        },
      }),
    );

    expect(tx.timeAccount.update).toHaveBeenCalledWith({
      where: { id: ids.account },
      data: { overtimeHours: 3.5 },
    });
    expect(audit.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'OVERTIME_APPROVED', entityId: ids.account }),
      tx,
    );
  });
});

describe('approved overtime without an account id', () => {
  const decision = {
    id: ids.workflow,
    assignmentId: ids.assignment,
    type: WorkflowType.OVERTIME_APPROVAL,
    entityType: 'EmploymentAssignment',
    entityId: ids.assignment,
    requestPayload: {
      personId: ids.person,
      periodStart: '2026-08-01T00:00:00.000Z',
      periodEnd: '2026-08-31T23:59:59.000Z',
      overtimeHours: 3,
      reason: 'Exam supervision ran late',
    },
  };
  const apply = async (account: object | null) => {
    const audit = { appendAudit: vi.fn() };
    const tx = {
      timeAccount: {
        findFirst: vi.fn(async () => account),
        update: vi.fn(async ({ data }) => ({ id: ids.account, ...data })),
      },
    };
    const service = new WorkflowAttendanceEffectsService(audit as never, {} as never, {} as never);
    await service.applyWorkflowEffect(input(tx, decision));
    return { tx, audit };
  };

  it('adds the hours to the account that exists by the time of the approval', async () => {
    const { tx } = await apply({ id: ids.account, overtimeHours: 1 });
    expect(tx.timeAccount.update).toHaveBeenCalledWith({
      where: { id: ids.account },
      data: { overtimeHours: 4 },
    });
  });

  it('records the approval while there is no account yet', async () => {
    const { tx, audit } = await apply(null);
    expect(tx.timeAccount.update).not.toHaveBeenCalled();
    expect(audit.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'OVERTIME_APPROVED', entityId: ids.assignment }),
      tx,
    );
  });
});
