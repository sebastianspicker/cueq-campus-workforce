/** Places bookings on the hour axis of a day, by Berlin wall-clock time. */
import { WORKING_TIME_CATEGORIES, type WeekPlan } from '@cueq/contracts';

export type WeekDay = WeekPlan['days'][number];
type Booking = WeekDay['bookings'][number];

export interface DayBlock {
  id: string;
  kind: 'worked' | 'running' | 'missing' | 'pause' | 'other';
  category: Booking['timeTypeCategory'];
  /** Hours since midnight, 0 to 24. */
  from: number;
  to: number;
  /** Null when the booking began the day before or runs into the next day. */
  startTime: string | null;
  endTime: string | null;
}

export interface DayGap {
  from: number;
  to: number;
  minutes: number;
}

export interface HourAxis {
  from: number;
  to: number;
}

const HOUR_MS = 3_600_000;
/** Longer interruptions separate two work periods and are not shown as a break. */
const LONGEST_BREAK_HOURS = 4;
/** A booking without an end has no length; this much room holds its label. */
const MISSING_HOURS = 4;

const clock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Berlin',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

export function hourOfDay(instant: string, day: Pick<WeekDay, 'dayStart' | 'dayEnd'>): number {
  const time = Date.parse(instant);
  if (time <= Date.parse(day.dayStart)) return 0;
  if (time >= Date.parse(day.dayEnd)) return 24;
  const [hours = 0, minutes = 0] = clock.format(time).split(':').map(Number);
  return hours + minutes / 60;
}

function blockKind(booking: Booking, runningId: string | null): DayBlock['kind'] {
  if (!booking.endTime) return booking.id === runningId ? 'running' : 'missing';
  if (booking.timeTypeCategory === 'PAUSE') return 'pause';
  return WORKING_TIME_CATEGORIES.includes(booking.timeTypeCategory) ? 'worked' : 'other';
}

export function dayBlocks(day: WeekDay, now: string, runningId: string | null): DayBlock[] {
  return day.bookings.map((booking, index) => {
    const kind = blockKind(booking, runningId);
    const from = hourOfDay(booking.startTime, day);
    const next = day.bookings[index + 1];
    const to =
      kind === 'missing'
        ? Math.min(from + MISSING_HOURS, next ? hourOfDay(next.startTime, day) : 24)
        : hourOfDay(booking.endTime ?? now, day);
    return {
      id: booking.id,
      kind,
      category: booking.timeTypeCategory,
      from,
      to,
      startTime:
        Date.parse(booking.startTime) < Date.parse(day.dayStart) ? null : booking.startTime,
      endTime:
        booking.endTime && Date.parse(booking.endTime) <= Date.parse(day.dayEnd)
          ? booking.endTime
          : null,
    };
  });
}

/** Unbooked time between two bookings of the same work period. */
export function dayGaps(blocks: DayBlock[]): DayGap[] {
  return blocks.flatMap((block, index) => {
    const next = blocks[index + 1];
    if (!next || block.kind === 'missing' || block.kind === 'running') return [];
    const hours = next.from - block.to;
    const minutes = Math.round(hours * 60);
    return minutes > 0 && hours <= LONGEST_BREAK_HOURS
      ? [{ from: block.to, to: next.from, minutes }]
      : [];
  });
}

/** 6 to 20 o'clock, wider when something lies outside. */
export function hourAxis(blocks: DayBlock[]): HourAxis {
  return {
    from: Math.min(6, ...blocks.map((block) => Math.floor(block.from))),
    to: Math.max(20, ...blocks.map((block) => Math.ceil(block.to))),
  };
}

export function axisPercent(hour: number, axis: HourAxis): number {
  const share = (hour - axis.from) / (axis.to - axis.from);
  return Math.round(Math.min(1, Math.max(0, share)) * 10_000) / 100;
}

export function axisTicks(axis: HourAxis): number[] {
  const first = Math.ceil(axis.from / 2) * 2;
  return Array.from({ length: Math.floor((axis.to - first) / 2) + 1 }, (_, i) => first + i * 2);
}

/** The server counted a running booking until `plannedAt`; add what has passed since. */
export function workedHours(
  day: WeekDay,
  blocks: DayBlock[],
  plannedAt: string,
  now: string,
): number {
  const runs = blocks.some(
    (block) => block.kind === 'running' && WORKING_TIME_CATEGORIES.includes(block.category),
  );
  const until = Math.min(Date.parse(now), Date.parse(day.dayEnd));
  const since = Math.max(0, until - Date.parse(plannedAt));
  return (day.workedMilliseconds + (runs ? since : 0)) / HOUR_MS;
}

/** Weekends only appear when something happens on them. */
export function visibleDays(plan: WeekPlan): WeekDay[] {
  return plan.days.filter(
    (day, index) =>
      index < 5 ||
      day.date === plan.today ||
      day.targetHours > 0 ||
      day.bookings.length > 0 ||
      day.absence !== null,
  );
}
