import { describe, expect, it } from 'vitest';
import { roundToTwo } from './precision.js';

describe('roundToTwo', () => {
  it.each([
    [8.575, 8.58],
    [1.005, 1.01],
    [-1.005, -1.01],
    [-8.575, -8.58],
    [2.674999, 2.67],
    [0.1 + 0.2, 0.3],
    [-0.001, 0],
  ])('rounds %s to %s', (value, rounded) => {
    expect(roundToTwo(value)).toBe(rounded);
  });
});
