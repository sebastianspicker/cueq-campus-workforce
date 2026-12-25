import { describe, expect, it } from 'vitest';
import {
  AuditEntriesQuerySchema,
  BookingCorrectionSchema,
  CreateEmploymentAssignmentSchema,
  CreateLeaveAdjustmentSchema,
  CreateShiftSchema,
  CreateWorkflowDelegationRuleSchema,
  IdSchema,
  OvertimeApprovalPayloadSchema,
  OvertimeApprovalRequestSchema,
  TimeRuleEvaluationRequestSchema,
  UpdateShiftSchema,
  UpdateWorkflowDelegationRuleSchema,
  WorkflowPolicyUpsertSchema,
} from '../index.js';

const id = 'c000000000000000000000001';
const at = (hour: number) => `2026-03-02T${String(hour).padStart(2, '0')}:00:00.000Z`;
const shift = { startTime: at(8), endTime: at(16), shiftType: 'DAY', minStaffing: 1 };
const policy = { escalationDeadlineHours: 24, escalationRoles: ['HR'] };
const rule = { delegatorId: id, delegateId: 'c000000000000000000000002', activeFrom: at(0) };
const overtime = {
  personId: id,
  periodStart: at(0),
  periodEnd: at(23),
  overtimeHours: 1,
  reason: 'Extra work for enrolment',
};
const adjustment = { personId: id, year: 2026, deltaDays: 1, reason: 'Correction' };
const correction = { bookingId: id, reason: 'Forgot to clock out' };
const term = {
  effectiveFrom: at(0),
  effectiveTo: null,
  organizationUnitId: id,
  supervisorId: null,
  workTimeModelId: null,
  weeklyHours: 40,
  dailyTargetHours: 8,
  workingDays: [1],
  employmentGroupId: id,
  holidayCalendarId: id,
  policyReferences: {},
};
const appointment = {
  personId: id,
  sourceSystem: 'hr',
  externalAppointmentId: null,
  label: 'Post',
  employmentStartDate: '2026-03-02T00:00:00.000Z',
  employmentEndDate: '2026-03-02T00:00:00.000Z',
  term,
};
const evaluation = {
  week: '2026-W10',
  targetHours: 40,
  intervals: [{ start: at(8), end: at(9), type: 'WORK' }],
};

describe('limits of numbers and texts', () => {
  it.each([
    ['shift staffing', CreateShiftSchema, shift, { minStaffing: 501 }],
    ['changed staffing', UpdateShiftSchema, {}, { minStaffing: 501 }],
    ['escalation deadline', WorkflowPolicyUpsertSchema, policy, { escalationDeadlineHours: 8761 }],
    ['rule priority', CreateWorkflowDelegationRuleSchema, rule, { priority: 1001 }],
    ['changed priority', UpdateWorkflowDelegationRuleSchema, {}, { priority: 1001 }],
    ['overtime hours', OvertimeApprovalRequestSchema, overtime, { overtimeHours: 1000.01 }],
    ['overtime fraction', OvertimeApprovalRequestSchema, overtime, { overtimeHours: 1.001 }],
    ['leave days above', CreateLeaveAdjustmentSchema, adjustment, { deltaDays: 367 }],
    ['leave days below', CreateLeaveAdjustmentSchema, adjustment, { deltaDays: -367 }],
    ['no leave days', CreateLeaveAdjustmentSchema, adjustment, { deltaDays: 0 }],
    ['leave day fraction', CreateLeaveAdjustmentSchema, adjustment, { deltaDays: 0.001 }],
    ['blank leave reason', CreateLeaveAdjustmentSchema, adjustment, { reason: '   ' }],
    ['blank correction reason', BookingCorrectionSchema, correction, { reason: ' '.repeat(12) }],
    ['long correction reason', BookingCorrectionSchema, correction, { reason: 'a'.repeat(1001) }],
    [
      'end before start',
      CreateEmploymentAssignmentSchema,
      appointment,
      {
        employmentEndDate: '2026-03-01T00:00:00.000Z',
      },
    ],
    ['long week label', TimeRuleEvaluationRequestSchema, evaluation, { week: 'w'.repeat(65) }],
  ])('refuses %s', (_name, schema, valid, change) => {
    if (Object.keys(valid).length) expect(schema.safeParse(valid).success).toBe(true);
    expect(schema.safeParse({ ...valid, ...change }).success).toBe(false);
  });

  it('accepts the largest values', () => {
    expect(CreateShiftSchema.safeParse({ ...shift, minStaffing: 500 }).success).toBe(true);
    for (const overtimeHours of [0.07, 1000]) {
      expect(OvertimeApprovalRequestSchema.safeParse({ ...overtime, overtimeHours }).success).toBe(
        true,
      );
    }
    for (const deltaDays of [-366, 0.29, 366]) {
      expect(CreateLeaveAdjustmentSchema.safeParse({ ...adjustment, deltaDays }).success).toBe(
        true,
      );
    }
  });

  it('still reads a stored overtime request that exceeds the limits of a new one', () => {
    const stored = { ...overtime, overtimeHours: 1.001 };
    expect(OvertimeApprovalPayloadSchema.safeParse(stored).success).toBe(true);
  });

  it('refuses an id that no record can have', () => {
    expect(IdSchema.safeParse(id).success).toBe(true);
    expect(IdSchema.safeParse(`c${'0'.repeat(64)}`).success).toBe(false);
  });

  it('filters audit entries of jobs and composite objects', () => {
    const query = {
      actorId: 'system:workflow-escalation',
      entityId: 'team-absence:unit:2026-03-01:2026-03-31',
    };
    expect(AuditEntriesQuerySchema.safeParse(query).success).toBe(true);
  });
});
