/** Reads environment-backed closing configuration at call time. */

/** Reads the automatic-cutoff switch, defaulting to enabled unless explicitly disabled. */
export function closingAutoCutoffEnabled(): boolean {
  const raw = (process.env.CLOSING_AUTO_CUTOFF_ENABLED ?? 'true').trim().toLowerCase();
  return !['0', 'false', 'no', 'off'].includes(raw);
}

/** Reads the manual review-start switch, which remains disabled by default. */
export function allowManualReviewStart(): boolean {
  const raw = (process.env.CLOSING_ALLOW_MANUAL_REVIEW_START ?? 'false').trim().toLowerCase();
  return ['1', 'true', 'yes', 'on'].includes(raw);
}

/** An empty setting counts as unset; a value that is not usable stops the start instead of being bent. */
function numberSetting(
  name: string,
  fallback: number,
  valid: (value: number) => boolean,
  expected: string,
): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!valid(value)) throw new Error(`${name} must be ${expected}, but is "${raw}".`);
  return value;
}

function wholeNumberIn(min: number, max: number) {
  return (value: number) => Number.isInteger(value) && value >= min && value <= max;
}

/** Reads the configured next-month cutoff day. */
export function closingCutoffDay(): number {
  return numberSetting(
    'CLOSING_CUTOFF_DAY',
    3,
    wholeNumberIn(1, 28),
    'a whole number from 1 to 28',
  );
}

/** Reads the configured local cutoff hour. */
export function closingCutoffHour(): number {
  return numberSetting(
    'CLOSING_CUTOFF_HOUR',
    12,
    wholeNumberIn(0, 23),
    'a whole number from 0 to 23',
  );
}

/** Reads the booking-gap threshold and rejects implausibly small configuration values. */
export function closingBookingGapMinutes(): number {
  return numberSetting(
    'CLOSING_BOOKING_GAP_MINUTES',
    240,
    wholeNumberIn(30, Number.MAX_SAFE_INTEGER),
    'a whole number of at least 30',
  );
}

/** Reads the absolute balance threshold used to flag closing anomalies. */
export function closingBalanceAnomalyHours(): number {
  return numberSetting(
    'CLOSING_BALANCE_ANOMALY_HOURS',
    40,
    (value) => Number.isFinite(value) && value > 0,
    'a number above 0',
  );
}

/** Reads every numeric setting once, so that a typing error stops the start. */
export function assertClosingSettings(): void {
  closingCutoffDay();
  closingCutoffHour();
  closingBookingGapMinutes();
  closingBalanceAnomalyHours();
}
