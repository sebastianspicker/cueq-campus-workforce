import { expect, it, vi } from 'vitest';
import { averageWorkingTimeFindings } from './closing-average-hours.js';

const period = {
  periodStart: new Date('2026-03-01T00:00:00.000Z'),
  periodEnd: new Date('2026-03-31T23:59:59.000Z'),
};
const population = { personIds: ['long', 'balanced', 'leave'], assignmentIds: ['a1', 'a2', 'a3'] };
const NRW = { id: 'nrw', holidayDates: [], region: 'DE-NW' };

it('warns about 55 h in every week and takes leave out of the average', async () => {
  const queryRaw = vi.fn(async (..._query: unknown[]) => [
    // All Christian holidays aside, 24 weeks of 55 h.
    { personId: 'long', workedMinutes: 24 * 55 * 60 },
    { personId: 'balanced', workedMinutes: 24 * 40 * 60 },
    // 40 h a week on average, but earned in 16 weeks because of eight weeks of leave.
    { personId: 'leave', workedMinutes: 24 * 40 * 60 },
  ]);
  const findAbsences = vi.fn(async () => [
    {
      personId: 'leave',
      startDate: new Date('2026-01-05T00:00:00.000Z'),
      endDate: new Date('2026-02-28T00:00:00.000Z'),
    },
  ]);
  const findings = await averageWorkingTimeFindings(
    {
      $queryRaw: queryRaw,
      absence: { findMany: findAbsences },
      employmentTerm: {
        findMany: async () =>
          population.personIds.map((personId) => ({
            assignment: { personId },
            holidayCalendar: NRW,
          })),
      },
    } as never,
    period,
    population,
  );

  expect(findings.map(({ reason, personId }) => [personId, reason])).toEqual([
    ['long', 'AVERAGE_WEEKLY_HOURS_EXCEEDED'],
    ['leave', 'AVERAGE_WEEKLY_HOURS_EXCEEDED'],
  ]);
  // 1 November 2025 (Saturday), 25 and 26 December and 1 January leave the 144 days.
  expect(findings[0]?.message).toContain('56.57 hours');
  // The window is the 24 weeks before 1 April.
  // Moments are bound through `utcSql`, so they sit inside a fragment of their own.
  const bound = queryRaw.mock.calls[0]?.flatMap(
    (value) => (value as { values?: unknown[] }).values ?? [value],
  );
  expect(bound).toContainEqual(new Date('2025-10-15T00:00:00.000Z'));
  expect(bound).toContainEqual(new Date('2026-04-01T00:00:00.000Z'));
  expect(findAbsences).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({ type: { notIn: ['COMP_TIME', 'FLEX_DAY'] } }),
    }),
  );
});
