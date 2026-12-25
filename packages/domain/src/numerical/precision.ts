/** Numeric precision conventions used by public domain calculations. */

/**
 * Round hour and day outputs to the precision used by public domain contracts, halves away from
 * zero. Fifteen digits drop the binary error first, so 8.575 counts as the half it was entered as.
 */
export function roundToTwo(value: number): number {
  const hundredths = Math.round(Number((Math.abs(value) * 100).toPrecision(15)));
  return (Math.sign(value) * hundredths) / 100 || 0;
}
