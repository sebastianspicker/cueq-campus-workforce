import { describe, expect, it } from 'vitest';
import type { ClosingChecklistResponse, ClosingPeriod } from '@cueq/contracts';
import { findingTime, formatDays, groupFindings, openChecks } from './checks';
import { timeTypeLabel } from '../../../shared/native-hr/time-type-picker';
import { bookingCorrection, bookingSpan, matching } from './correction-draft';
import { missingUnits, monthBefore } from './create-periods';
import { exportFileName } from './export-file-name';

type Item = ClosingChecklistResponse['items'][number];
const item = (code: string, severity: string, status: string) =>
  ({ code, severity, status }) as Item;
const periodOf = (organizationUnitId: string | null) => ({ organizationUnitId }) as ClosingPeriod;

it('finds the month before, across the year', () => {
  expect(monthBefore('2027-01')).toBe('2026-12');
  expect(monthBefore('2026-03')).toBe('2026-02');
});

it('offers the units of the month before that have none yet', () => {
  const before = [periodOf('library'), periodOf('physics'), periodOf(null)];
  expect(missingUnits(before, [periodOf('physics')])).toEqual(['library']);
});

it('lists what holds the month up before the notes, and leaves out what is settled', () => {
  const checks = [
    item('GAPS', 'WARNING', 'OPEN'),
    item('DONE', 'ERROR', 'RESOLVED'),
    item('ACCOUNTS', 'ERROR', 'OPEN'),
  ];
  expect(openChecks(checks).map(({ code }) => code)).toEqual(['ACCOUNTS', 'GAPS']);
});

it('says when a finding was, if that is known', () => {
  const finding = { reason: 'X', message: 'x' };
  expect(findingTime(finding, 'en')).toBe('');
  expect(findingTime({ ...finding, day: '2026-03-12' }, 'en')).toContain('12');
});

it('writes the bounds of an account as days', () => {
  const account = { from: '2026-03-01T00:00:00.000Z', to: '2026-03-31T23:59:59.000Z' };
  expect(findingTime({ reason: 'X', message: 'x', ...account }, 'de')).toBe(', 1.–31. März 2026');
});

it('puts the days of one person into one line, days in a row as a range', () => {
  const on = (personName: string, day: string) => ({
    reason: 'GAP',
    message: 'x',
    personId: personName,
    personName,
    day,
  });
  const groups = groupFindings([
    on('Eva', '2026-03-03'),
    on('Eva', '2026-03-04'),
    on('Ali', '2026-03-04'),
    on('Eva', '2026-03-09'),
  ]);
  expect(groups.map(({ finding, days }) => [finding.personName, days.length])).toEqual([
    ['Eva', 3],
    ['Ali', 1],
  ]);
  expect(formatDays(groups[0]?.days ?? [], 'de')).toBe('3.–4. März 2026, 9. März 2026');
});

it('names files by month, unit and revision', () => {
  const start = '2026-02-01T00:00:00.000Z';
  expect(
    exportFileName(
      { periodStart: start, organizationUnitName: 'Bibliothek / Süd' },
      { format: 'CSV_V3', revision: 2 },
    ),
  ).toBe('lohn-2026-02-bibliothek-süd-2.csv');
  expect(
    exportFileName(
      { periodStart: start, organizationUnitName: null },
      { format: 'XML_V3', revision: 1 },
    ),
  ).toBe('lohn-2026-02-gesamt-1.xml');
});

describe('a booking correction', () => {
  const id = (last: string) => `c00000000000000000000000${last}`.slice(0, 25);
  const target = { workflowId: id('1'), personId: id('2') };
  const draft = {
    start: '2026-02-10T08:00',
    end: '2026-02-10T12:00',
    timeTypeId: id('3'),
    assignmentId: '',
    reason: ' Vergessene Buchung vom Vormittag ',
  };

  it('is sent in Berlin time with the reason trimmed', () => {
    expect(bookingCorrection(target, draft)).toMatchObject({
      startTime: '2026-02-10T07:00:00.000Z',
      endTime: '2026-02-10T11:00:00.000Z',
      reason: 'Vergessene Buchung vom Vormittag',
    });
  });

  it('is not sent when it ends before it starts or names an hour that does not exist', () => {
    expect(bookingCorrection(target, { ...draft, end: '2026-02-10T07:00' })).toBeNull();
    expect(bookingCorrection(target, { ...draft, start: '2026-03-29T02:30' })).toBeNull();
  });
});

it('keeps the stored instant of a time nobody edited', () => {
  const booking = {
    startTime: '2026-10-25T01:30:20.000Z', // the second 02:30 of that night
    endTime: '2026-10-25T05:00:45.000Z',
  };
  const body = bookingCorrection(
    { workflowId: 'c000000000000000000000001', personId: 'c000000000000000000000002' },
    {
      start: '2026-10-25T02:30',
      end: '2026-10-25T07:00',
      timeTypeId: 'c000000000000000000000003',
      assignmentId: '',
      reason: 'Gehen wurde zu früh gebucht',
    },
    'c000000000000000000000004',
    booking,
  );
  expect(body).toMatchObject({
    startTime: booking.startTime,
    endTime: '2026-10-25T06:00:00.000Z',
  });
});

it('keeps two people of the same name apart', () => {
  const on = (personId: string, day: string) => ({
    reason: 'GAP',
    message: 'x',
    personId,
    personName: 'Eva Muster',
    day,
  });
  expect(groupFindings([on('c1', '2026-03-03'), on('c2', '2026-03-04')])).toHaveLength(2);
});

it('shows the last day of a section that ends where the next begins', () => {
  const section = { from: '2026-03-01T00:00:00.000Z', to: '2026-03-16T00:00:00.000Z' };
  expect(findingTime({ reason: 'X', message: 'x', ...section }, 'de')).toBe(', 1.–15. März 2026');
});

it('finds people by any part of their name, in any order', () => {
  const eva = { firstName: 'Eva', lastName: 'Muster' };
  const ulla = { firstName: 'Ulla', lastName: 'Müller-Lüdenscheidt' };
  expect(matching([eva, ulla], 'muster, e')).toEqual([eva]);
  expect(matching([eva, ulla], 'MÜL')).toEqual([ulla]);
  expect(matching([eva, ulla], '  ')).toEqual([]);
});

it('names the day of a booking once', () => {
  const booking = { startTime: '2026-03-02T08:00:00.000Z', endTime: '2026-03-02T12:00:00.000Z' };
  expect(bookingSpan(booking, 'de', 'kein Ende')).toBe('2. März 2026, 09:00–13:00');
  expect(bookingSpan({ ...booking, endTime: null }, 'de', 'kein Ende')).toBe(
    '2. März 2026, 09:00, kein Ende',
  );
});

it('shows the code of a time type only to tell two of the same name apart', () => {
  const type = (id: string, code: string, name: string) =>
    ({ id, code, name, nameEn: null }) as Parameters<typeof timeTypeLabel>[0];
  const work = type('1', 'WORK', 'Arbeit');
  const types = [work, type('2', 'A', 'Pforte'), type('3', 'B', 'Pforte')];
  expect(types.map((entry) => timeTypeLabel(entry, types, 'de'))).toEqual([
    'Arbeit',
    'Pforte (A)',
    'Pforte (B)',
  ]);
});
