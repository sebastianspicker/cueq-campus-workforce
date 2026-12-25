/**
 * Groups the work of one person into work periods. Rest, breaks and the daily maximum are judged
 * per work period, not per calendar date, so a night shift is one shift.
 */
const HOUR_MS = 3_600_000;

/** Product choice: a pause of up to four hours interrupts a shift, it does not end it. */
const MAX_INTERRUPTION_MS = 4 * HOUR_MS;
/** The individual working day lasts 24 hours from the start of the shift. */
const WORKING_DAY_MS = 24 * HOUR_MS;

export interface WorkInterval {
  startMs: number;
  endMs: number;
  /** Work during on-call duty. It interrupts a rest, which then starts again. */
  isDeployment?: boolean;
}

export interface WorkPeriod {
  startMs: number;
  endMs: number;
  workMs: number;
  /** Sum of the interruptions that are long enough to count as a break. */
  breakMs: number;
  /** Longest working time between two breaks. */
  longestRunMs: number;
}

export interface ShortRest {
  previousEndMs: number;
  nextStartMs: number;
}

/** Sorts intervals and joins those that overlap or touch, so no time counts twice. */
export function mergeWorkIntervals(intervals: readonly WorkInterval[]): WorkInterval[] {
  const merged: WorkInterval[] = [];
  for (const interval of [...intervals].sort((a, b) => a.startMs - b.startMs)) {
    const previous = merged.at(-1);
    if (previous && interval.startMs <= previous.endMs) {
      previous.endMs = Math.max(previous.endMs, interval.endMs);
      // A shift that begins right after a call-out is a shift, and its rest is judged.
      if (!interval.isDeployment) delete previous.isDeployment;
    } else {
      merged.push({ ...interval });
    }
  }
  return merged;
}

/** Work without a rest in between. */
interface Stretch {
  startMs: number;
  endMs: number;
  intervals: WorkInterval[];
}

/** Joins each item to the stretch before it when `continues` says so. */
function joinStretches(
  items: readonly Stretch[],
  continues: (current: Stretch, next: Stretch) => boolean,
): Stretch[] {
  const joined: Stretch[] = [];
  for (const next of items) {
    const current = joined.at(-1);
    if (current && continues(current, next)) {
      current.endMs = next.endMs;
      current.intervals.push(...next.intervals);
    } else {
      joined.push({ ...next, intervals: [...next.intervals] });
    }
  }
  return joined;
}

/**
 * Joins intervals into stretches of work. Gaps under four hours are interruptions as long as the
 * stretch spans at most 24 hours. A longer gap below the minimum rest is one only if everything
 * up to the end of the *next stretch* still leaves room for the rest within 24 hours (a split
 * shift); looking at the next interval alone would hide a short night before a day with a break.
 */
function stretches(
  intervals: readonly WorkInterval[],
  minRestMs: number,
  mustSplitAt: ReadonlySet<number> = new Set(),
): Stretch[] {
  const single = intervals.map((interval) => ({
    startMs: interval.startMs,
    endMs: interval.endMs,
    intervals: [interval],
  }));
  const interrupted = joinStretches(
    single,
    (current, next) =>
      next.startMs - current.endMs < MAX_INTERRUPTION_MS &&
      next.endMs - current.startMs <= WORKING_DAY_MS,
  );
  return joinStretches(
    interrupted,
    (current, next) =>
      next.startMs - current.endMs < minRestMs &&
      next.endMs - current.startMs <= WORKING_DAY_MS - minRestMs &&
      !mustSplitAt.has(next.startMs),
  );
}

/** Whether a full rest lies between the previous shift and one of the call-outs after it. */
function hasRestBeforeCallOut(shiftEndMs: number, callOuts: WorkInterval[], minRestMs: number) {
  let endMs = shiftEndMs;
  return callOuts.some((call) => {
    const isRest = call.startMs - endMs >= minRestMs;
    endMs = call.endMs;
    return isRest;
  });
}

/**
 * Between two shifts one uninterrupted minimum rest is owed: before, between or after the call-outs
 * that lie in between. Before the first known shift only the time after the last call-out counts.
 * Work that is not a call-out is a shift here, however short, also right after a call-out.
 */
function findShortRests(intervals: readonly WorkInterval[], minRestMs: number): ShortRest[] {
  const callOuts = intervals.filter((interval) => interval.isDeployment);
  const shifts = stretches(
    intervals.filter((interval) => !interval.isDeployment),
    minRestMs,
  );
  const shortRests: ShortRest[] = [];
  let shiftEndMs: number | undefined;
  for (const { startMs: nextStartMs, endMs } of shifts) {
    const after = shiftEndMs ?? -Infinity;
    const between = callOuts.filter((call) => call.startMs >= after && call.endMs <= nextStartMs);
    const previousEndMs = between.at(-1)?.endMs ?? after;
    const isRested =
      nextStartMs - previousEndMs >= minRestMs ||
      (shiftEndMs !== undefined && hasRestBeforeCallOut(shiftEndMs, between, minRestMs));
    if (!isRested) shortRests.push({ previousEndMs, nextStartMs });
    shiftEndMs = endMs;
  }
  return shortRests;
}

/** Expects merged intervals. Gaps below `minBreakMs` are neither work nor break. */
export function groupWorkPeriods(
  intervals: readonly WorkInterval[],
  { minRestMs, minBreakMs }: { minRestMs: number; minBreakMs: number },
): { periods: WorkPeriod[]; shortRests: ShortRest[] } {
  const shortRests = findShortRests(intervals, minRestMs);
  // A rest that was too short is no break of the shift that follows it.
  const afterShortRest = new Set(shortRests.map((rest) => rest.nextStartMs));
  const periods = stretches(intervals, minRestMs, afterShortRest).map((stretch) =>
    toPeriod(stretch, minBreakMs, afterShortRest),
  );
  return { periods, shortRests };
}

function toPeriod(
  { startMs, endMs, intervals }: Stretch,
  minBreakMs: number,
  afterShortRest: ReadonlySet<number>,
): WorkPeriod {
  const period: WorkPeriod = { startMs, endMs, workMs: 0, breakMs: 0, longestRunMs: 0 };
  let runMs = 0;
  let previousEndMs = startMs;
  for (const interval of intervals) {
    const workMs = interval.endMs - interval.startMs;
    const gapMs = interval.startMs - previousEndMs;
    const isBreak = gapMs >= minBreakMs;
    if (isBreak && !afterShortRest.has(interval.startMs)) period.breakMs += gapMs;
    runMs = isBreak ? workMs : runMs + workMs;
    period.workMs += workMs;
    period.longestRunMs = Math.max(period.longestRunMs, runMs);
    previousEndMs = interval.endMs;
  }
  return period;
}
