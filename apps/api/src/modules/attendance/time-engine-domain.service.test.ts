import { Role } from '@cueq/database';
import { expect, it, vi } from 'vitest';
import { TimeEngineDomainService } from './time-engine-domain.service.js';

it('tests hours against the limits HR has set, not only those of the catalog', async () => {
  const evaluate = async (dailyMaxMinutes: number) => {
    const service = new TimeEngineDomainService(
      { appendAudit: vi.fn() } as never,
      { personForUser: async () => ({ id: 'hr' }) } as never,
      { getThresholdsAt: async () => ({ dailyMaxMinutes, minRestMinutes: 660 }) },
    );
    const result = await service.timeEngineEvaluate({ role: Role.HR } as never, {
      week: '2026-W10',
      targetHours: 8,
      intervals: [
        { start: '2026-03-02T06:00:00.000Z', end: '2026-03-02T11:00:00.000Z', type: 'WORK' },
        { start: '2026-03-02T11:45:00.000Z', end: '2026-03-02T17:45:00.000Z', type: 'WORK' },
      ],
    });
    return result.violations.map(({ code }) => code);
  };
  await expect(evaluate(600)).resolves.toEqual(['MAX_DAILY_HOURS_EXCEEDED']);
  await expect(evaluate(720)).resolves.toEqual([]);
});
