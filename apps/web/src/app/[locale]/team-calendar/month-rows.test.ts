import { expect, it } from 'vitest';
import { monthRows } from './month-rows';

const entry = (personId: string, personName: string, startDate: string, endDate: string) => ({
  id: `${personId}-${startDate}`,
  personId,
  assignmentId: 'a',
  personName,
  startDate,
  endDate,
  status: 'APPROVED' as const,
  visibilityStatus: 'ABSENT' as const,
});

it('groups by person and cuts absences at the edges of the month', () => {
  const rows = monthRows(
    [
      entry('b', 'Zoe Beck', '2026-04-10', '2026-04-10'),
      entry('a', 'Änne Adler', '2026-03-28', '2026-04-02'),
      entry('a', 'Änne Adler', '2026-04-29', '2026-05-04'),
    ],
    '2026-04-01',
    '2026-04-30',
  );
  expect(rows.map((row) => row.name)).toEqual(['Änne Adler', 'Zoe Beck']);
  expect(rows[0]?.entries.map(({ fromDay, toDay }) => [fromDay, toDay])).toEqual([
    [1, 2],
    [29, 30],
  ]);
});
