import { describe, expect, it } from 'vitest';
import { TimeThresholdsUpsertSchema } from './policy.js';

const accepts = (input: object) => TimeThresholdsUpsertSchema.safeParse(input).success;

describe('TimeThresholdsUpsertSchema', () => {
  it('accepts the regular limits and stricter ones without a reason', () => {
    expect(accepts({ dailyMaxMinutes: 600, minRestMinutes: 660 })).toBe(true);
    expect(accepts({ dailyMaxMinutes: 480, minRestMinutes: 720, effectiveFrom: '2026-07' })).toBe(
      true,
    );
  });

  it.each([
    { dailyMaxMinutes: 600, minRestMinutes: 66 },
    { dailyMaxMinutes: 60, minRestMinutes: 660 },
    { dailyMaxMinutes: 721, minRestMinutes: 660 },
  ])('rejects typing errors even with a reason: %o', (limits) => {
    expect(accepts({ ...limits, exceptionBasis: 'Dienstvereinbarung 12/2026' })).toBe(false);
  });

  it.each([
    { dailyMaxMinutes: 720, minRestMinutes: 660 },
    { dailyMaxMinutes: 600, minRestMinutes: 600 },
  ])('needs a written legal basis for %o', (limits) => {
    expect(accepts(limits)).toBe(false);
    expect(accepts({ ...limits, exceptionBasis: '         x' })).toBe(false);
    expect(accepts({ ...limits, exceptionBasis: 'Dienstvereinbarung 12/2026' })).toBe(true);
  });

  it('rejects a start inside a month', () => {
    expect(
      accepts({ dailyMaxMinutes: 600, minRestMinutes: 660, effectiveFrom: '2026-07-15' }),
    ).toBe(false);
  });
});
