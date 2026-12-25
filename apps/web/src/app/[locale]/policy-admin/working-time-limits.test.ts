import { expect, it } from 'vitest';
import { limitsIn, needsLegalBasis } from './working-time-limits';

it('asks for the legal basis exactly when the limits are looser than the regular protection', () => {
  expect(needsLegalBasis({ dailyMaxMinutes: 600, minRestMinutes: 660 })).toBe(false);
  expect(needsLegalBasis({ dailyMaxMinutes: 480, minRestMinutes: 720 })).toBe(false);
  expect(needsLegalBasis({ dailyMaxMinutes: 601, minRestMinutes: 660 })).toBe(true);
  expect(needsLegalBasis({ dailyMaxMinutes: 600, minRestMinutes: 659 })).toBe(true);
});

it('compares a change with the limits that apply in the chosen month', () => {
  const version = (id: string, activeFrom: string, dailyMaxMinutes: number) => ({
    id,
    activeFrom,
    activeTo: null,
    dailyMaxMinutes,
    minRestMinutes: 660,
  });
  const overview = {
    dailyMaxMinutes: 600,
    minRestMinutes: 660,
    latestVersionId: 'planned',
    versions: [
      version('planned', '2026-04-01T00:00:00.000Z', 480),
      version('current', '2026-01-01T00:00:00.000Z', 600),
    ],
  };
  expect(limitsIn('2026-03', overview).dailyMaxMinutes).toBe(600);
  expect(limitsIn('2026-04', overview).dailyMaxMinutes).toBe(480);
  expect(limitsIn('2026-03', { ...overview, versions: [] }).dailyMaxMinutes).toBe(600);
});
