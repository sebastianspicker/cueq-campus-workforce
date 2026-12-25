import { Role } from '@cueq/database';
import { describe, expect, it } from 'vitest';
import { planHrImport, type HrImportSnapshot, type StoredPerson } from './hr-import-plan.js';
import { validateHrImportRows, type ParsedHrImportRow } from './hr-import-validation.js';

const day = (value: string) => new Date(`${value}T00:00:00.000Z`);

const term = (over: Partial<StoredPerson['employmentAssignments'][0]['terms'][0]> = {}) => ({
  id: 'term-1',
  effectiveFrom: null,
  effectiveTo: null,
  organizationUnitId: 'unit-a',
  supervisorId: 'id-lead',
  workTimeModelId: 'model-a',
  weeklyHours: 20,
  dailyTargetHours: 4,
  workingDays: [1, 2, 3, 4, 5],
  employmentGroupId: 'group',
  holidayCalendarId: 'calendar',
  recordsTime: true,
  policyReferences: {},
  ...over,
});
const appointment = (terms = [term()], end: Date | null = null) => ({
  id: 'appointment-1',
  employmentStartDate: null,
  employmentEndDate: end,
  terms,
});
const stored = (externalId: string, over: Partial<StoredPerson> = {}): StoredPerson => ({
  id: `id-${externalId}`,
  externalId,
  email: `${externalId}@example.test`,
  firstName: 'Test',
  lastName: externalId,
  role: Role.EMPLOYEE,
  employmentStartDate: null,
  employmentEndDate: null,
  organizationUnitId: 'unit-a',
  supervisorId: 'id-lead',
  workTimeModelId: 'model-a',
  personnelFields: [],
  employmentAssignments: [appointment()],
  ...over,
});
const row = (externalId: string, over: Partial<ParsedHrImportRow> = {}): ParsedHrImportRow => ({
  externalId,
  firstName: 'Test',
  lastName: externalId,
  email: `${externalId}@example.test`,
  ...over,
});
const snapshot = (over: Partial<HrImportSnapshot> = {}): HrImportSnapshot => ({
  people: [],
  units: [{ id: 'unit-a', name: 'Lehrstuhl Müller' }],
  models: [{ id: 'model-a', name: 'Teilzeit 50', weeklyHours: 19.92, dailyTargetHours: 3.98 }],
  lockedPeriods: [],
  today: day('2026-12-24'),
  assignableRoles: new Set([Role.EMPLOYEE, Role.TEAM_LEAD, Role.SHIFT_PLANNER]),
  ...over,
});
function plan(over: Partial<HrImportSnapshot>, ...input: ParsedHrImportRow[]) {
  return planHrImport(snapshot(over), validateHrImportRows(input).rows);
}
const codes = (result: ReturnType<typeof plan>) =>
  result.issues.map((issue) => [issue.externalId, issue.code]);
const lockedNovember = [
  { organizationUnitId: null, periodStart: day('2026-11-01'), periodEnd: day('2026-11-30') },
];

describe('HR import plan: new people', () => {
  it('imports the others when one new person lacks a start date after a locked month', () => {
    const result = plan(
      { lockedPeriods: lockedNovember },
      row('new-1'),
      row('new-2', { employmentStartDate: '2026-12-01' }),
      row('new-3', { employmentStartDate: '2026-11-15' }),
    );

    expect(result.creates.map((create) => create.row.externalId)).toEqual(['new-2']);
    expect(codes(result)).toEqual([
      ['new-1', 'START_DATE_REQUIRED'],
      ['new-3', 'NEW_HIRE_IN_LOCKED_PERIOD'],
    ]);
  });

  it('keeps units apart whose names differ only in an umlaut and reuses exact names', () => {
    const result = plan(
      {},
      row('a', { organizationUnit: 'Lehrstuhl Müller' }),
      row('b', { organizationUnit: 'Lehrstuhl Möller' }),
      row('c', { organizationUnit: 'Физика' }),
      row('d', { organizationUnit: 'Химия' }),
    );

    expect(result.unitsToCreate).toEqual(['Lehrstuhl Möller', 'Физика', 'Химия']);
  });

  it('refuses a name that two stored units carry, for the rows that need it only', () => {
    const units = [
      { id: 'unit-a', name: 'Doppelt' },
      { id: 'unit-b', name: 'Doppelt' },
    ];
    const result = plan({ units }, row('a', { organizationUnit: 'Doppelt' }), row('b'));

    expect(codes(result)).toEqual([['a', 'AMBIGUOUS_NAME']]);
    expect(result.creates).toHaveLength(1);
  });

  it('lets two part-time people share a stored model, each with their own hours', () => {
    const result = plan(
      {},
      row('a', { workTimeModel: 'Teilzeit 50', weeklyHours: '10', dailyTargetHours: '2' }),
      row('b', { workTimeModel: 'Teilzeit 50', weeklyHours: '19.92' }),
    );

    expect(codes(result)).toEqual([]);
    expect(result.creates).toHaveLength(2);
    expect(result.modelsToCreate).toEqual([]);
  });

  it('cannot tell the hours of a new model whose rows differ', () => {
    const result = plan(
      {},
      row('a', { workTimeModel: 'Neu', weeklyHours: '20', dailyTargetHours: '4' }),
      row('b', { workTimeModel: 'Neu', weeklyHours: '30', dailyTargetHours: '6' }),
      row('c'),
    );

    expect(codes(result)).toEqual([
      ['a', 'CONFLICTING_MODEL_HOURS'],
      ['b', 'CONFLICTING_MODEL_HOURS'],
    ]);
    expect(result.creates.map((create) => create.row.externalId)).toEqual(['c']);
  });

  it('needs both hours or neither for a new model', () => {
    const result = plan(
      {},
      row('a', { workTimeModel: 'Halb', weeklyHours: '20' }),
      row('b', { workTimeModel: 'Neu' }),
    );

    expect(codes(result)).toEqual([['a', 'NEW_MODEL_HOURS_INCOMPLETE']]);
    expect(result.modelsToCreate).toEqual([
      { name: 'Neu', weeklyHours: 39.83, dailyTargetHours: 7.97 },
    ]);
  });

  it('creates an administrator from the feed as an employee and says so', () => {
    const result = plan({}, row('adm', { role: 'ADMIN' }));

    expect(result.creates[0]?.role).toBe(Role.EMPLOYEE);
    expect(codes(result)).toEqual([['adm', 'ROLE_NOT_ASSIGNABLE']]);
  });

  it('never takes a privileged role away', () => {
    const result = plan(
      { people: [stored('hr', { role: Role.HR })] },
      row('hr', { role: 'EMPLOYEE' }),
    );

    expect(codes(result)).toEqual([['hr', 'ROLE_NOT_ASSIGNABLE']]);
    expect(result.updates).toEqual([]);
  });
});

describe('HR import plan: changes to appointments', () => {
  const people = [stored('e1'), stored('lead', { role: Role.TEAM_LEAD })];

  it('leaves a transfer without change date and imports everyone else', () => {
    const result = plan({ people }, row('e1', { organizationUnit: 'Neue Einheit' }), row('new-1'));

    expect(codes(result)).toEqual([['e1', 'CHANGE_DATE_REQUIRED']]);
    expect(result.creates).toHaveLength(1);
    expect(result.updates).toEqual([]);
    expect(result.unitsToCreate).toEqual(['Unassigned']);
  });

  it('plans a dated term for a transfer and new hours', () => {
    const result = plan(
      { people },
      row('e1', { organizationUnit: 'Neue Einheit', weeklyHours: '30', changeDate: '2027-01-01' }),
    );

    expect(result.updates[0]?.termChange).toMatchObject({
      from: day('2027-01-01'),
      unit: 'Neue Einheit',
      weeklyHours: 30,
    });
  });

  it('refuses a change date that has passed', () => {
    const result = plan({ people }, row('e1', { weeklyHours: '30', changeDate: '2026-12-01' }));

    expect(codes(result)).toEqual([['e1', 'CHANGE_DATE_NOT_IN_FUTURE']]);
  });

  it('compares hours with the appointment, not with the shared model', () => {
    const result = plan(
      { people },
      row('e1', { workTimeModel: 'Teilzeit 50', weeklyHours: '20', dailyTargetHours: '4' }),
    );

    expect(codes(result)).toEqual([]);
    expect(result.unchanged).toBe(1);
  });

  it('accepts values that a planned term already records', () => {
    const planned = [
      term({ id: 'term-2', effectiveFrom: day('2027-03-01'), weeklyHours: 30 }),
      term({ effectiveTo: day('2027-03-01') }),
    ];
    const person = stored('e1', { employmentAssignments: [appointment(planned)] });

    for (const weeklyHours of ['20', '30']) {
      expect(plan({ people: [person] }, row('e1', { weeklyHours })).unchanged).toBe(1);
    }
  });

  it('keeps the supervisor when the column is absent and clears it when the cell is blank', () => {
    expect(plan({ people }, row('e1')).unchanged).toBe(1);
    expect(plan({ people }, row('e1', { supervisorExternalId: null })).issues[0]?.code).toBe(
      'CHANGE_DATE_REQUIRED',
    );
  });

  it('names the appointment changes it cannot place', () => {
    const two = stored('e1', {
      employmentAssignments: [appointment(), { ...appointment(), id: 'appointment-2' }],
    });
    const result = plan({ people: [two] }, row('e1', { weeklyHours: '30' }));

    expect(codes(result)).toEqual([['e1', 'SEVERAL_APPOINTMENTS']]);
  });

  it('accepts a coming end date and reports a past or rewritten one', () => {
    const coming = plan({ people }, row('e1', { employmentEndDate: '2027-06-30' }));
    expect(coming.updates[0]?.endDate).toEqual({
      assignmentId: 'appointment-1',
      date: day('2027-06-30'),
    });

    const past = plan({ people }, row('e1', { employmentEndDate: '2026-06-30' }));
    expect(codes(past)).toEqual([['e1', 'EMPLOYMENT_DATE_DIFFERS']]);

    const ending = stored('e1', { employmentEndDate: day('2027-01-31') });
    const rewritten = plan({ people: [ending] }, row('e1', { employmentEndDate: '2027-06-30' }));
    expect(codes(rewritten)).toEqual([['e1', 'EMPLOYMENT_DATE_DIFFERS']]);
  });

  it('keeps a row whose end date is that of one of several appointments', () => {
    const open = { ...appointment([term()]), id: 'side', employmentEndDate: null };
    const main = { ...appointment([term()]), employmentEndDate: day('2027-12-31') };
    const two = stored('e1', { employmentEndDate: null, employmentAssignments: [main, open] });
    const input = row('e1', { employmentEndDate: '2027-12-31', lastName: 'New' });

    const result = plan({ people: [two] }, input);
    expect(codes(result)).toEqual([]);
    expect(result.updates).toMatchObject([{ identity: { lastName: 'New' } }]);
    expect(result.updates[0]?.endDate).toBeUndefined();

    const other = plan({ people: [two] }, row('e1', { employmentEndDate: '2028-03-31' }));
    expect(codes(other)).toEqual([['e1', 'EMPLOYMENT_DATE_DIFFERS']]);
  });

  it('reports identity conflicts per row', () => {
    const result = plan(
      { people: [stored('leaver', { email: 'x@example.test' })] },
      row('x'),
      row('y'),
    );

    expect(codes(result)).toEqual([['x', 'IDENTITY_CONFLICT']]);
    expect(result.creates).toHaveLength(1);
  });

  it('imports a person whose supervisor is unknown without one and reports it', () => {
    const result = plan({}, row('a', { supervisorExternalId: 'nobody' }));

    expect(codes(result)).toEqual([['a', 'SUPERVISOR_NOT_FOUND']]);
    expect(result.creates[0]?.supervisor).toBeUndefined();
  });
});

describe('HR import plan: supervisors the file cannot resolve', () => {
  const unsupervised = () =>
    stored('e1', {
      supervisorId: null,
      employmentAssignments: [appointment([term({ supervisorId: null })])],
    });

  it.each([
    ['without a change date', {}],
    ['with a change date', { changeDate: '2027-01-01' }],
  ])('keeps the rest of a stored person row, %s', (_case, extra) => {
    const result = plan(
      { people: [unsupervised()] },
      row('e1', { supervisorExternalId: 'nobody', lastName: 'New', ...extra }),
    );

    expect(codes(result)).toEqual([['e1', 'SUPERVISOR_NOT_FOUND']]);
    expect(result.updates).toMatchObject([{ identity: { lastName: 'New' } }]);
    expect(result.updates[0]?.termChange).toBeUndefined();
  });

  it('imports a new person without the supervisor and does not freeze them on the next run', () => {
    const input = row('e1', { supervisorExternalId: 'nobody' });
    const first = plan({}, input);
    expect(codes(first)).toEqual([['e1', 'SUPERVISOR_NOT_FOUND']]);
    expect(first.creates).toHaveLength(1);

    const second = plan({ people: [unsupervised()] }, input);
    expect(codes(second)).toEqual([['e1', 'SUPERVISOR_NOT_FOUND']]);
    expect(second).toMatchObject({ updates: [], unchanged: 1 });
  });

  it('treats a supervisor whose own row is not imported as not stated', () => {
    const result = plan(
      { people: [unsupervised()], lockedPeriods: lockedNovember },
      row('boss'),
      row('e1', { supervisorExternalId: 'boss', lastName: 'New' }),
    );

    expect(codes(result)).toEqual([
      ['boss', 'START_DATE_REQUIRED'],
      ['e1', 'SUPERVISOR_NOT_FOUND'],
    ]);
    expect(result.updates).toMatchObject([{ identity: { lastName: 'New' } }]);
  });

  it('says so when a supervisor became known too late for a change of the row', () => {
    const lead = stored('lead', { externalId: null, email: 'lead@example.test' });
    const result = plan(
      { people: [unsupervised(), lead], lockedPeriods: lockedNovember },
      row('boss'),
      row('lead', { email: 'lead@example.test', supervisorExternalId: 'boss', lastName: 'New' }),
      row('e1', { supervisorExternalId: 'lead', changeDate: '2027-01-01' }),
    );

    // Either the change is planned or the row is reported, never neither.
    const planned = result.updates.some((update) => update.termChange?.supervisor);
    const reported = codes(result).some(([id]) => id === 'e1');
    expect(planned || reported).toBe(true);
  });

  it('finds a supervisor who gets their staff number in this run', () => {
    const lead = stored('lead', {
      externalId: null,
      supervisorId: null,
      role: Role.TEAM_LEAD,
      employmentAssignments: [appointment([term({ supervisorId: null })])],
    });
    const person = stored('e1', {
      supervisorId: lead.id,
      employmentAssignments: [appointment([term({ supervisorId: lead.id })])],
    });
    const result = plan(
      { people: [lead, person] },
      row('lead'),
      row('e1', { supervisorExternalId: 'lead' }),
    );

    expect(codes(result)).toEqual([]);
    expect(result).toMatchObject({ unchanged: 1 });
    expect(result.updates.map((update) => update.row.externalId)).toEqual(['lead']);
  });

  it('counts a row whose only difference cannot be made as unchanged', () => {
    const boss = row('boss', { workTimeModel: 'Neu', weeklyHours: '20' });
    const result = plan(
      { people: [unsupervised()] },
      boss,
      row('e1', { supervisorExternalId: 'boss', changeDate: '2027-01-01' }),
    );

    expect(codes(result)).toEqual([
      ['boss', 'NEW_MODEL_HOURS_INCOMPLETE'],
      ['e1', 'SUPERVISOR_NOT_FOUND'],
    ]);
    expect(result).toMatchObject({ updates: [], unchanged: 1 });
  });
});
