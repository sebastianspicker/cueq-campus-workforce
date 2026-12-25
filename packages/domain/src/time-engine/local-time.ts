/** Projects instants into a time zone with plain arithmetic between clock changes. */
const MINUTE_MS = 60_000;
/** Clock changes happen on quarter hours, so one offset holds for each of them. */
const QUARTER_MS = 15 * MINUTE_MS;
const DAY_MS = 86_400_000;
const MINUTES_PER_DAY = 1440;
const MAX_CACHED_VALUES = 20_000;

/** Returns local wall-clock minus UTC, in milliseconds, for an instant. */
export type OffsetLookup = (timestamp: number) => number;

function createOffsetLookup(timezone: string): OffsetLookup {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    hourCycle: 'h23',
  });
  const offsets = new Map<number, number>();
  return (timestamp) => {
    const quarter = Math.floor(timestamp / QUARTER_MS);
    const known = offsets.get(quarter);
    if (known !== undefined) return known;

    const parts = new Map(
      formatter
        .formatToParts(new Date(quarter * QUARTER_MS))
        .map((part) => [part.type, Number(part.value)]),
    );
    const part = (type: Intl.DateTimeFormatPartTypes) => parts.get(type) ?? 0;
    const offset =
      Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute')) -
      quarter * QUARTER_MS;
    if (offsets.size >= MAX_CACHED_VALUES) offsets.clear();
    offsets.set(quarter, offset);
    return offset;
  };
}

let lastLookup: { timezone: string; offsetAt: OffsetLookup } | null = null;

/** Keeps the lookup of the last time zone: closing asks for the same one thousands of times. */
export function offsetLookup(timezone: string): OffsetLookup {
  if (lastLookup?.timezone !== timezone) {
    lastLookup = { timezone, offsetAt: createOffsetLookup(timezone) };
  }
  return lastLookup.offsetAt;
}

/** The local calendar day of an instant, counted from 1 January 1970. */
export function localDay(timestamp: number, offsetAt: OffsetLookup): number {
  return Math.floor((timestamp + offsetAt(timestamp)) / DAY_MS);
}

const isoDates = new Map<number, string>();

/** YYYY-MM-DD of a day number. */
export function isoDateOfDay(day: number): string {
  let date = isoDates.get(day);
  if (date === undefined) {
    date = new Date(day * DAY_MS).toISOString().slice(0, 10);
    if (isoDates.size >= MAX_CACHED_VALUES) isoDates.clear();
    isoDates.set(day, date);
  }
  return date;
}

/** 0 = Sunday to 6 = Saturday. */
export function weekdayOfDay(day: number): number {
  // 1 January 1970 was a Thursday.
  return (((day + 4) % 7) + 7) % 7;
}

/** The Monday of the ISO week that contains the day. */
export function mondayOfDay(day: number): number {
  return day - ((weekdayOfDay(day) + 6) % 7);
}

export interface LocalStretch {
  startMs: number;
  endMs: number;
  day: number;
  minuteOfDay: number;
}

function firstClockChange(from: number, to: number, offsetAt: OffsetLookup): number {
  const offset = offsetAt(from);
  let cursor = (Math.floor(from / QUARTER_MS) + 1) * QUARTER_MS;
  while (cursor < to && offsetAt(cursor) === offset) cursor += QUARTER_MS;
  return Math.min(cursor, to);
}

/**
 * Splits an interval at local midnights, at the given minutes of the day (ascending) and at clock
 * changes. Everything inside one stretch therefore has the same date and lies on the same side of
 * every edge.
 */
export function forEachLocalStretch(
  interval: { startMs: number; endMs: number },
  edgeMinutes: readonly number[],
  offsetAt: OffsetLookup,
  visit: (stretch: LocalStretch) => void,
): void {
  let cursor = interval.startMs;
  while (cursor < interval.endMs) {
    const offset = offsetAt(cursor);
    const day = localDay(cursor, offsetAt);
    const minuteOfDay = Math.floor((cursor + offset - day * DAY_MS) / MINUTE_MS);
    const edge = edgeMinutes.find((minute) => minute > minuteOfDay) ?? MINUTES_PER_DAY;
    let endMs = Math.min(interval.endMs, day * DAY_MS + edge * MINUTE_MS - offset);
    if (offsetAt(endMs - 1) !== offset) endMs = firstClockChange(cursor, endMs, offsetAt);
    visit({ startMs: cursor, endMs, day, minuteOfDay });
    cursor = endMs;
  }
}

/** Parse an `HH:MM` wall-clock value into minutes after midnight, or return null if invalid. */
export function parseLocalTimeToMinute(localTime: string): number | null {
  const [hourRaw, minuteRaw] = localTime.split(':');
  const hour = Number(hourRaw);
  const minute = Number(minuteRaw);

  if (
    !Number.isInteger(hour) ||
    !Number.isInteger(minute) ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59
  ) {
    return null;
  }
  return hour * 60 + minute;
}

/** Test a local minute against a window, including windows that cross midnight. */
export function isWithinWindow(
  localMinuteOfDay: number,
  startMinute: number,
  endMinute: number,
): boolean {
  if (startMinute === endMinute) return true;
  if (startMinute < endMinute) {
    return localMinuteOfDay >= startMinute && localMinuteOfDay < endMinute;
  }
  return localMinuteOfDay >= startMinute || localMinuteOfDay < endMinute;
}
