import { ConflictException, Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LifecycleAutomationWorker } from './lifecycle-automation.worker.js';

type RuleFixture = {
  id: string;
  templateId: string;
  organizationUnitId: string;
  trigger: 'APPOINTMENT_START' | 'APPOINTMENT_END' | 'DATE';
  triggerDate: Date | null;
  offsetDays: number;
  conditions: Record<string, unknown>;
  enabled: boolean;
  lastFailureCode: string | null;
  authorizedById: string;
  createdAt: Date;
};

const rule: RuleFixture = {
  id: 'rule-1',
  templateId: 'template-1',
  organizationUnitId: 'ou-1',
  trigger: 'APPOINTMENT_START',
  triggerDate: null,
  offsetDays: 0,
  conditions: {},
  enabled: true,
  lastFailureCode: null,
  authorizedById: 'actor-1',
  createdAt: new Date('2026-09-01T13:00:00.000Z'),
};

type Row = Record<string, unknown>;
const day = (value: string) => new Date(`${value}T00:00:00.000Z`);

function setup(overrides: Partial<typeof rule> = {}, others: Row[] = [], running: Row[] = []) {
  const activeRule = { ...rule, ...overrides };
  const assignment = {
    id: 'assignment-1',
    personId: 'person-1',
    sourceSystem: 'HR',
    employmentStartDate: new Date('2026-09-03T00:00:00.000Z'),
    employmentEndDate: activeRule.trigger === 'APPOINTMENT_END' ? day('2026-09-03') : null,
    createdAt: new Date('2026-08-01T00:00:00.000Z'),
  };
  const existing: Row[] = [];
  const candidates = [assignment];
  const prisma = {
    lifecycleAutomationRule: {
      findMany: vi.fn(async ({ where }) =>
        where.enabled && !activeRule.enabled ? [] : [activeRule],
      ),
      update: vi.fn(async ({ data }) => Object.assign(activeRule, data)),
    },
    employmentAssignment: {
      findMany: vi.fn(async ({ where }) => (where.personId ? [assignment, ...others] : candidates)),
    },
    lifecycleInstance: {
      findMany: vi.fn(async ({ where }) => (where.status === 'ACTIVE' ? running : existing)),
    },
  };
  const assignments = {
    resolveInterval: vi.fn().mockResolvedValue({
      organizationUnitId: 'ou-1',
      term: { employmentGroupId: 'group-1' },
    }),
  };
  const instances = {
    activate: vi.fn().mockResolvedValue({ id: 'instance-1' }),
    cancelSuperseded: vi.fn(),
  };
  return {
    worker: new LifecycleAutomationWorker(
      prisma as never,
      assignments as never,
      instances as never,
    ),
    prisma,
    instances,
    existing,
    candidates,
    activeRule,
  };
}

describe('LifecycleAutomationWorker', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-07T12:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('recovers an eligible appointment date missed since rule creation', async () => {
    const { worker, instances } = setup();

    await worker.runOnce();

    expect(instances.activate).toHaveBeenCalledWith(
      'actor-1',
      expect.objectContaining({
        eventKey: 'automation:rule-1:assignment-1:2026-09-03',
        baseDate: '2026-09-03',
      }),
      { automationRuleId: 'rule-1' },
    );
  });

  it('does not scan assignments for a DATE trigger due before the rule existed', async () => {
    const { worker, prisma, instances } = setup({
      trigger: 'DATE',
      triggerDate: new Date('2026-08-15T00:00:00.000Z'),
    });

    await worker.runOnce();

    expect(prisma.employmentAssignment.findMany).not.toHaveBeenCalled();
    expect(instances.activate).not.toHaveBeenCalled();
  });

  it('skips a candidate whose exact event key exists and activates a changed base date', async () => {
    const { worker, instances, existing, candidates } = setup();
    existing.push({ eventKey: 'automation:rule-1:assignment-1:2026-09-03' });

    await worker.runOnce();
    expect(instances.activate).not.toHaveBeenCalled();

    // The start date moved: the old instance has a different key, so the rule fires again.
    Object.assign(candidates[0] as object, { employmentStartDate: day('2026-09-04') });
    await worker.runOnce();
    expect(instances.activate).toHaveBeenCalledWith(
      'actor-1',
      expect.objectContaining({ eventKey: 'automation:rule-1:assignment-1:2026-09-04' }),
      { automationRuleId: 'rule-1' },
    );
  });

  it('starts nothing for a rule that was switched off', async () => {
    const { worker, instances } = setup({ enabled: false });
    await worker.runOnce();
    expect(instances.activate).not.toHaveBeenCalled();
  });

  const other = (start: string | null, end: string | null) => ({
    id: 'assignment-2',
    personId: 'person-1',
    employmentStartDate: start && day(start),
    employmentEndDate: end && day(end),
  });

  it.each([
    ['APPOINTMENT_END', 'goes on the next day', other('2026-09-04', null), {}, 0],
    ['APPOINTMENT_END', 'goes on within the gap', other('2026-10-05', null), {}, 0],
    ['APPOINTMENT_END', 'returns much later', other('2026-10-06', null), {}, 1],
    ['APPOINTMENT_END', 'ended before', other(null, '2026-08-31'), {}, 1],
    [
      'APPOINTMENT_END',
      'goes on without a gap allowed',
      other('2026-09-05', null),
      { maxGapDays: 0 },
      1,
    ],
    [
      'APPOINTMENT_END',
      'asks for every appointment',
      other('2026-09-04', null),
      { scope: 'APPOINTMENT' },
      1,
    ],
    ['APPOINTMENT_START', 'already works here', other(null, null), {}, 0],
    ['APPOINTMENT_START', 'left the day before', other('2026-01-01', '2026-09-02'), {}, 0],
    ['APPOINTMENT_START', 'left long ago', other('2025-01-01', '2026-08-01'), {}, 1],
  ] as const)('%s: a person who %s', async (trigger, _name, appointment, conditions, started) => {
    const { worker, instances } = setup({ trigger, conditions }, [appointment]);
    await worker.runOnce();
    expect(instances.activate).toHaveBeenCalledTimes(started);
  });

  it('ends a running checklist after its date moved or the person stays', async () => {
    const running = (baseDate: string) => ({
      id: 'instance-9',
      eventKey: `automation:rule-1:assignment-1:${baseDate}`,
      baseDate: day(baseDate),
      personId: 'person-1',
      assignment: { ...other(null, '2026-09-03'), id: 'assignment-1' },
    });
    const trigger = 'APPOINTMENT_END';
    const unchanged = setup({ trigger }, [], [running('2026-09-03')]);
    await unchanged.worker.runOnce();
    expect(unchanged.instances.cancelSuperseded).not.toHaveBeenCalled();

    const moved = setup({ trigger }, [], [running('2026-08-31')]);
    await moved.worker.runOnce();
    expect(moved.instances.cancelSuperseded).toHaveBeenCalledWith('actor-1', 'instance-9');

    const stays = setup({ trigger }, [other('2026-09-04', null)], [running('2026-09-03')]);
    await stays.worker.runOnce();
    expect(stays.instances.cancelSuperseded).toHaveBeenCalledOnce();
  });

  it('keeps the reason of a failure on the rule until a run succeeds', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { worker, instances, activeRule } = setup();
    instances.activate.mockRejectedValueOnce(
      new ConflictException({ code: 'LIFECYCLE_RESPONSIBLE_MISSING', message: 'Missing' }),
    );
    await worker.runOnce();
    expect(activeRule).toMatchObject({
      lastFailureCode: 'LIFECYCLE_RESPONSIBLE_MISSING',
      lastFailedAt: new Date('2026-09-07T12:00:00.000Z'),
    });
    expect(warn).toHaveBeenCalledWith(
      expect.stringMatching(/rule-1.*assignment-1.*LIFECYCLE_RESPONSIBLE_MISSING/),
    );
    await worker.runOnce();
    expect(activeRule).toMatchObject({ lastFailureCode: null, lastFailedAt: null });
    warn.mockRestore();
  });

  it('goes on with the next rule after a broken one', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { worker, prisma, instances, activeRule } = setup();
    const broken = { ...activeRule, id: 'rule-0', conditions: { maxGapDays: 'x' } };
    prisma.lifecycleAutomationRule.findMany.mockResolvedValue([broken, activeRule]);
    await worker.runOnce();
    expect(instances.activate).toHaveBeenCalledOnce();
    warn.mockRestore();
  });
});

describe('LifecycleAutomationWorker with equal dates and competing processes', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-07T12:00:00.000Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const twin = (id: string, end: string | null, unit = 'ou-1', until: string | null = null) => ({
    id,
    sourceSystem: 'CUEQ',
    terms: [
      {
        organizationUnitId: unit,
        employmentGroupId: null,
        effectiveFrom: null,
        effectiveTo: until && day(until),
      },
    ],
    personId: 'person-1',
    employmentStartDate: day('2026-09-03'),
    employmentEndDate: end && day(end),
  });

  it.each([
    ['APPOINTMENT_START', null],
    ['APPOINTMENT_END', '2026-09-03'],
  ] as const)('%s on the same day counts once', async (trigger, end) => {
    const smaller = setup({ trigger }, [twin('assignment-0', end)]);
    await smaller.worker.runOnce();
    expect(smaller.instances.activate).not.toHaveBeenCalled();

    const larger = setup({ trigger }, [twin('assignment-2', end)]);
    await larger.worker.runOnce();
    expect(larger.instances.activate).toHaveBeenCalledOnce();

    // An appointment the rule does not apply to starts nothing, so it must not hold back this one.
    for (const other of [
      twin('assignment-0', end, 'ou-2'),
      // It was in the unit of the rule once, but not on that day.
      twin('assignment-0', end, 'ou-1', '2026-08-01'),
    ]) {
      const elsewhere = setup({ trigger }, [other]);
      await elsewhere.worker.runOnce();
      expect(elsewhere.instances.activate).toHaveBeenCalledOnce();
    }
  });

  const running = (id: string, baseDate: string, end: string | null = '2026-09-03') => ({
    id: 'instance-9',
    eventKey: `automation:rule-1:${id}:${baseDate}`,
    baseDate: day(baseDate),
    personId: 'person-1',
    assignment: { ...twin(id, end) },
  });

  it('ends the second of two checklists for the same last day', async () => {
    const trigger = 'APPOINTMENT_END';
    const second = setup(
      { trigger },
      [twin('assignment-0', '2026-09-03')],
      [running('assignment-1', '2026-09-03')],
    );
    await second.worker.runOnce();
    expect(second.instances.cancelSuperseded).toHaveBeenCalledOnce();
  });

  it('keeps a running checklist of a switched-off rule when the date moves', async () => {
    const trigger = 'APPOINTMENT_END';
    const moved = setup({ trigger, enabled: false }, [], [running('assignment-1', '2026-08-31')]);
    await moved.worker.runOnce();
    expect(moved.instances.cancelSuperseded).not.toHaveBeenCalled();

    // Without an end date the person stays.
    const stays = setup(
      { trigger, enabled: false },
      [],
      [running('assignment-1', '2026-08-31', null)],
    );
    await stays.worker.runOnce();
    expect(stays.instances.cancelSuperseded).toHaveBeenCalledOnce();
  });

  it('does not record a lock held by the other process on the rule', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { worker, instances, activeRule } = setup();
    instances.activate.mockRejectedValueOnce(
      new ConflictException({ code: 'PERSON_WRITE_IN_PROGRESS', retryable: true }),
    );
    await worker.runOnce();
    expect(activeRule.lastFailureCode).toBeNull();
    warn.mockRestore();
  });
});
