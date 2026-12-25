import { BadRequestException, ConflictException } from '@nestjs/common';
import { WorkflowType } from '@cueq/database';
import { describe, expect, it, vi } from 'vitest';
import type {
  WorkflowEffectInput,
  WorkflowPreApprovalInput,
} from '../../application/ports/workflow-side-effects.port.js';
import { WorkflowSchedulingEffectsService } from './workflow-scheduling-effects.service.js';

const ids = {
  actor: 'c00000000000000000000001',
  shift: 'c00000000000000000000002',
  fromPerson: 'c00000000000000000000003',
  toPerson: 'c00000000000000000000004',
  assignment: 'c00000000000000000000005',
  workflow: 'c00000000000000000000006',
  unit: 'c00000000000000000000007',
  sourceEmployment: 'c00000000000000000000008',
  targetEmployment: 'c00000000000000000000009',
};

function decision(): WorkflowEffectInput['decision'] {
  return {
    id: ids.workflow,
    assignmentId: ids.sourceEmployment,
    type: WorkflowType.SHIFT_SWAP,
    entityType: 'Shift',
    entityId: ids.shift,
    requestPayload: {
      shiftId: ids.shift,
      assignmentId: ids.sourceEmployment,
      toAssignmentId: ids.targetEmployment,
      fromPersonId: ids.fromPerson,
      toPersonId: ids.toPerson,
      reason: 'The incoming colleague can cover this scheduled shift.',
      targetConsentAt: '2026-08-01T10:00:00.000Z',
    },
  };
}

function shift() {
  return {
    id: ids.shift,
    rosterId: 'roster-1',
    startTime: new Date('2099-08-21T08:00:00.000Z'),
    endTime: new Date('2099-08-21T16:00:00.000Z'),
    updatedAt: new Date('2026-07-01T00:00:00.000Z'),
    assignments: [
      { id: ids.assignment, personId: ids.fromPerson, assignmentId: ids.sourceEmployment },
    ],
    roster: { organizationUnitId: ids.unit },
  };
}

const thresholds = {
  getThresholdsAt: vi.fn().mockResolvedValue({ dailyMaxMinutes: 600, minRestMinutes: 660 }),
};
const notifications = { append: vi.fn().mockResolvedValue(undefined) };
const noBooking = { findFirst: vi.fn().mockResolvedValue(null) };
const create = (audit: unknown, assignments: unknown) =>
  new WorkflowSchedulingEffectsService(
    audit as never,
    assignments as never,
    thresholds as never,
    notifications,
  );

describe('WorkflowSchedulingEffectsService', () => {
  it('replaces the assignment and audits an approved swap through the supplied transaction', async () => {
    const audit = { appendAudit: vi.fn().mockResolvedValue(undefined) };
    const tx = {
      booking: { ...noBooking, findMany: vi.fn().mockResolvedValue([]) },
      shift: { findUnique: vi.fn().mockResolvedValue(shift()) },
      absence: { findMany: vi.fn().mockResolvedValue([]) },
      onCallDeployment: { findMany: vi.fn().mockResolvedValue([]) },
      shiftAssignment: {
        findFirst: vi.fn().mockResolvedValue(null),
        findMany: vi.fn().mockResolvedValue([]),
        delete: vi.fn().mockResolvedValue(undefined),
        create: vi.fn().mockResolvedValue(undefined),
      },
    };
    const assignments = {
      resolveInterval: vi.fn().mockResolvedValue({
        assignment: { id: ids.targetEmployment },
        organizationUnitId: ids.unit,
      }),
    };
    const service = create(audit, assignments);

    await service.applyWorkflowEffect({
      actorId: ids.actor,
      action: 'APPROVE',
      decision: decision(),
      reason: 'Swap approved after roster review.',
      tx: tx as unknown as WorkflowEffectInput['tx'],
    });

    expect(tx.shiftAssignment.delete).toHaveBeenCalledWith({ where: { id: ids.assignment } });
    expect(tx.shiftAssignment.create).toHaveBeenCalledWith({
      data: {
        shiftId: ids.shift,
        personId: ids.toPerson,
        assignmentId: ids.targetEmployment,
      },
    });
    expect(audit.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'SHIFT_SWAP_APPLIED', entityId: ids.shift }),
      tx,
    );
  });

  it('rejects a duplicate target assignment during pre-approval without writes', async () => {
    const tx = {
      booking: noBooking,
      shift: {
        findUnique: vi.fn().mockResolvedValue({
          ...shift(),
          assignments: [
            { id: ids.assignment, personId: ids.fromPerson, assignmentId: ids.sourceEmployment },
            { id: 'target-row', personId: ids.toPerson, assignmentId: ids.targetEmployment },
          ],
        }),
      },
      shiftAssignment: { delete: vi.fn(), create: vi.fn() },
    };
    const service = create(
      { appendAudit: vi.fn() },
      {
        resolveInterval: vi.fn().mockResolvedValue({
          assignment: { id: ids.targetEmployment },
          organizationUnitId: ids.unit,
        }),
      },
    );

    await expect(
      service.validateWorkflowPreApproval({
        decision: decision(),
        tx: tx as unknown as WorkflowPreApprovalInput['tx'],
      }),
    ).rejects.toThrow(BadRequestException);
    expect(tx.shiftAssignment.delete).not.toHaveBeenCalled();
    expect(tx.shiftAssignment.create).not.toHaveBeenCalled();
  });

  it('rejects a swap onto a person with an approved absence without writes', async () => {
    const tx = {
      booking: { ...noBooking, findMany: vi.fn().mockResolvedValue([]) },
      shift: { findUnique: vi.fn().mockResolvedValue(shift()) },
      onCallDeployment: { findMany: vi.fn().mockResolvedValue([]) },
      absence: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'absence-1',
            type: 'SICK',
            startDate: new Date('2099-08-21T00:00:00.000Z'),
            endDate: new Date('2099-08-21T00:00:00.000Z'),
          },
        ]),
      },
      shiftAssignment: {
        findFirst: vi.fn().mockResolvedValue(null),
        findMany: vi.fn().mockResolvedValue([]),
        delete: vi.fn(),
        create: vi.fn(),
      },
    };
    const service = create(
      { appendAudit: vi.fn() },
      {
        resolveInterval: vi.fn().mockResolvedValue({
          assignment: { id: ids.targetEmployment },
          organizationUnitId: ids.unit,
        }),
      },
    );

    await expect(
      service.applyWorkflowEffect({
        actorId: ids.actor,
        action: 'APPROVE',
        decision: decision(),
        reason: 'Swap approved after roster review.',
        tx: tx as unknown as WorkflowEffectInput['tx'],
      }),
    ).rejects.toThrow(ConflictException);
    expect(tx.shiftAssignment.delete).not.toHaveBeenCalled();
    expect(tx.shiftAssignment.create).not.toHaveBeenCalled();
  });

  it.each([
    ['the shift has started', { startTime: new Date('2026-01-05T08:00:00.000Z') }, null, {}],
    ['time is booked on the shift', {}, { id: 'booking-1' }, {}],
    ['the colleague has not agreed', {}, null, { targetConsentAt: undefined }],
    [
      'the shift moved after the colleague agreed',
      {},
      null,
      {
        consentShiftStart: '2099-08-21T06:00:00.000Z',
        consentShiftEnd: '2099-08-21T14:00:00.000Z',
      },
    ],
    [
      'a consent without times is older than the last change of the shift',
      { updatedAt: new Date('2026-08-02T00:00:00.000Z') },
      null,
      {},
    ],
  ])('refuses to approve a swap when %s', async (_case, shiftChange, booking, payloadChange) => {
    const tx = {
      shift: { findUnique: vi.fn().mockResolvedValue({ ...shift(), ...shiftChange }) },
      booking: { findFirst: vi.fn().mockResolvedValue(booking) },
      shiftAssignment: { delete: vi.fn(), create: vi.fn() },
    };
    const asked = decision();
    Object.assign(asked.requestPayload as object, payloadChange);
    const service = create({ appendAudit: vi.fn() }, { resolveInterval: vi.fn() });

    await expect(
      service.validateWorkflowPreApproval({
        decision: asked,
        tx: tx as unknown as WorkflowPreApprovalInput['tx'],
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('keeps a consent for the times the shift still has, whatever else changed', async () => {
    const tx = {
      shift: {
        findUnique: vi
          .fn()
          .mockResolvedValue({ ...shift(), updatedAt: new Date('2026-08-02T00:00:00.000Z') }),
      },
      booking: noBooking,
    };
    const asked = decision();
    Object.assign(asked.requestPayload as object, {
      consentShiftStart: '2099-08-21T08:00:00.000Z',
      consentShiftEnd: '2099-08-21T16:00:00.000Z',
    });
    const service = create(
      { appendAudit: vi.fn() },
      {
        resolveInterval: vi.fn().mockResolvedValue({ organizationUnitId: ids.unit }),
      },
    );

    await expect(
      service.validateWorkflowPreApproval({
        decision: asked,
        tx: tx as unknown as WorkflowPreApprovalInput['tx'],
      }),
    ).resolves.toBeUndefined();
  });
});
