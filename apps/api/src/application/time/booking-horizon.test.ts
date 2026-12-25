import { describe, expect, it } from 'vitest';
import { assertNotAfterTomorrow, isAfterTomorrow } from './booking-horizon.js';

describe('the latest time a booking may name', () => {
  // 23:30 in Berlin on 28 March 2026, the evening before the clocks go forward.
  const now = new Date('2026-03-28T22:30:00.000Z');

  it('is the end of tomorrow in Berlin', () => {
    expect(isAfterTomorrow(new Date('2026-03-29T22:00:00.000Z'), now)).toBe(false);
    expect(isAfterTomorrow(new Date('2026-03-29T22:00:00.001Z'), now)).toBe(true);
  });

  it('is demanded of every time given', () => {
    expect(() => assertNotAfterTomorrow(new Date(), null, undefined)).not.toThrow();
    expect(() => assertNotAfterTomorrow(new Date(), new Date('9999-01-01'))).toThrow(
      'after tomorrow',
    );
  });
});
