import { createElement } from 'react';
import { expect, it } from 'vitest';
import { endDatePayload } from './end-date';
import { expectReadable, renderScreen } from '../../../shared/native-hr/screen-test';
import { nativePayload } from '../../../shared/native-hr/native-payload';
import { AccountTable } from './account-table';
import { AppointmentList, openedAppointment } from './appointment-list';
import { AdjustmentTable, adjustmentDays } from './leave-account';
import { AppointmentInput, assignmentFields, isoDay } from './employment-fields';
import EmploymentPage from './page';
import { ConflictList, ReviewList } from './record-notes';
import { openingValuesPayload } from './opening-values';
import { canBeExempted, TermHistory } from './term-history';
import { accountDays, emptySplit, splitAccountPayload } from './time-account-draft';

const account = {
  id: 'c00000000000000000000701',
  personId: 'c00000000000000000000702',
  assignmentId: 'c00000000000000000000703',
  periodStart: '2026-01-01T00:00:00.000Z',
  periodEnd: '2026-01-31T23:59:59.000Z',
  targetHours: 160,
  actualHours: 170,
  balance: 10,
  overtimeHours: 4,
  createdAt: '2026-02-01T00:00:00.000Z',
  updatedAt: '2026-02-01T00:00:00.000Z',
};

it('ends an account that stops at a change of terms on the day before', () => {
  const cut = { periodStart: account.periodStart, periodEnd: '2026-03-16T00:00:00.000Z' };
  expect(accountDays(cut).last).toBe('2026-03-15');
});

it('splits at a day in Berlin time and keeps the outer bounds of the account', () => {
  expect(accountDays(account)).toEqual({ first: '2026-01-01', last: '2026-01-31' });
  const draft = {
    ...emptySplit(),
    cuts: ['2026-01-16'],
    reason: 'Change of weekly hours',
    segments: [
      { targetHours: '80', actualHours: '90', overtimeHours: '4' },
      { targetHours: '80', actualHours: '80', overtimeHours: '0' },
    ],
  };
  const { body } = splitAccountPayload(account, draft);
  expect(body?.segments.map((s) => [s.periodStart, s.periodEnd, s.balance])).toEqual([
    [account.periodStart, '2026-01-16T00:00:00.000Z', 10],
    ['2026-01-16T00:00:00.000Z', account.periodEnd, 0],
  ]);
  expect(splitAccountPayload(account, { ...draft, cuts: ['2026-02-01'] }).problem).toBe('days');
  const short = [draft.segments[0]!, { ...draft.segments[1]!, targetHours: '70' }];
  expect(splitAccountPayload(account, { ...draft, segments: short }).problem).toBe('sums');
});

it('asks the first day of an appointment once and derives the first term from it', () => {
  const body = AppointmentInput.parse(
    nativePayload(assignmentFields, {
      personId: account.personId,
      label: 'Library',
      sourceSystem: 'HR',
      employmentStartDate: '2026-02-01',
      employmentEndDate: '2026-12-31',
      'term.organizationUnitId': 'c00000000000000000000704',
      'term.weeklyHours': '39.83',
      'term.dailyTargetHours': '7.97',
      'term.workingDays': '1,2,3,4,5',
      'term.employmentGroupId': 'c00000000000000000000705',
      'term.holidayCalendarId': 'c00000000000000000000706',
    }),
  );
  expect(body.term.effectiveFrom).toBe('2026-02-01T00:00:00.000Z');
  expect(body.term.effectiveTo).toBe('2027-01-01T00:00:00.000Z');
  expect(body.openingLeaveDays).toBeNull();
  expect(isoDay('1.5.2026')).toBe('2026-05-01');
});

it('sends the last day or null with the version that was read', () => {
  const read = { updatedAt: account.updatedAt };
  expect(endDatePayload(read, '2026-03-31', 'Vertrag').employmentEndDate).toBe(
    '2026-03-31T00:00:00.000Z',
  );
  expect(endDatePayload(read, '', 'Verlängert')).toMatchObject({
    employmentEndDate: null,
    expectedUpdatedAt: account.updatedAt,
  });
});

it('sends all values brought forward together, empty ones as nothing', () => {
  const read = {
    openingBalanceHours: 3,
    openingLeaveYear: 2026,
    openingLeaveDays: 2,
    updatedAt: account.updatedAt,
  };
  expect(openingValuesPayload(read, { hours: '-1.5', year: '', days: '' }, 'Altsystem')).toEqual({
    openingBalanceHours: -1.5,
    openingLeaveYear: null,
    openingLeaveDays: null,
    reason: 'Altsystem',
    expectedUpdatedAt: account.updatedAt,
  });
});

it('opens the chosen appointment, else the own current one, else the only one', () => {
  const [a, b] = [{ id: 'a' }, { id: 'b' }];
  expect(openedAppointment([a, b], 'b', 'a')).toBe(b);
  expect(openedAppointment([a, b], null, 'a')).toBe(a);
  expect(openedAppointment([a, b], null, null)).toBeUndefined();
  expect(openedAppointment([b], null, null)).toBe(b);
});

it('offers the exemption only for terms that still run and record time', () => {
  const now = new Date('2026-03-01T00:00:00.000Z');
  const term = (recordsTime: boolean, effectiveTo: string | null) => ({ recordsTime, effectiveTo });
  expect(canBeExempted(term(true, null), now)).toBe(true);
  expect(canBeExempted(term(true, '2026-07-01T00:00:00.000Z'), now)).toBe(true);
  expect(canBeExempted(term(true, '2026-02-01T00:00:00.000Z'), now)).toBe(false);
  expect(canBeExempted(term(false, null), now)).toBe(false);
});

it('shows appointments, terms, notes and accounts in words', () => {
  const markup = renderScreen(
    createElement(
      'div',
      null,
      createElement(AppointmentList, {
        selected: null,
        empty: '',
        onSelect: () => {},
        items: [
          {
            id: account.assignmentId,
            personId: account.personId,
            sourceSystem: 'HR',
            externalAppointmentId: null,
            label: 'Bibliothek',
            legacy: false,
            employmentStartDate: '2026-01-01T00:00:00.000Z',
            employmentEndDate: null,
            openingBalanceHours: 3.5,
            openingLeaveYear: 2026,
            openingLeaveDays: 12,
            terms: [],
            termsNextCursor: null,
            createdAt: account.createdAt,
            updatedAt: account.updatedAt,
          },
        ],
      }),
      createElement(TermHistory, {
        terms: [
          {
            id: 'c00000000000000000000707',
            effectiveFrom: '2026-01-01T00:00:00.000Z',
            effectiveTo: '2026-07-01T00:00:00.000Z',
            organizationUnitId: 'c00000000000000000000704',
            organizationUnitName: 'Pforte',
            supervisorId: null,
            supervisorName: null,
            workTimeModelId: null,
            workTimeModelName: null,
            weeklyHours: 39.83,
            dailyTargetHours: 7.97,
            workingDays: [1, 2],
            employmentGroupId: 'c00000000000000000000705',
            employmentGroupName: 'TV-L (1)',
            holidayCalendarId: 'c00000000000000000000706',
            holidayCalendarName: 'NRW (1)',
            recordsTime: true,
            policyReferences: {},
          },
        ],
      }),
      createElement(ReviewList, {
        items: [
          {
            kind: 'CAPABILITY_GRANT',
            id: 'c00000000000000000000708',
            from: '2026-01-01T00:00:00.000Z',
            to: null,
            reason: 'ACTIVE_GRANT',
            previousDays: null,
            days: null,
            capability: 'documents.read',
            scope: 'ORGANIZATION',
          },
        ],
      }),
      createElement(ConflictList, {
        records: [
          {
            kind: 'BOOKING',
            id: 'c00000000000000000000709',
            from: '2026-03-02T07:00:00.000Z',
            to: '2026-03-02T15:00:00.000Z',
          },
        ],
      }),
      createElement(AccountTable, {
        rows: [account],
        actions: { split: () => {}, discard: () => {} },
      }),
    ),
  );
  expectReadable(markup);
  expect(markup).toContain('30. Juni 2026');
});

it('offers an employee no way to create or configure', () => {
  const markup = renderScreen(createElement(EmploymentPage), {
    capabilities: ['personnel.read'],
  });
  expect(markup).not.toContain('<form');
  expect(markup).not.toContain('<summary');
});

it('takes leave days away without a typed minus sign and shows corrections with their sign', () => {
  expect(adjustmentDays('add', '2.5')).toBe(2.5);
  expect(adjustmentDays('remove', '1')).toBe(-1);
  const { personId, assignmentId } = account;
  const row = { id: account.id, personId, assignmentId, year: 2026, createdAt: account.createdAt };
  const markup = renderScreen(
    createElement(AdjustmentTable, {
      rows: [{ ...row, deltaDays: -1.5, reason: 'Doppelt übertragen' }],
    }),
  );
  expect(markup).toContain('−1,5');
  expect(markup).toContain('1. Februar 2026');
  expectReadable(markup);
});
