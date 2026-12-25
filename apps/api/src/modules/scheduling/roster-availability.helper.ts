/** Blocks shift assignment to people on approved leave, without the minimum rest or over the daily maximum. */
import { ConflictException } from '@nestjs/common';
import { AbsenceStatus, type Prisma } from '@cueq/database';
import {
  absenceAppliesTo,
  evaluateOnCallRestCompliance,
  groupWorkPeriods,
  mergeWorkIntervals,
  requiredBreakMinutes,
  roundToTwo,
  type ShortRest,
} from '@cueq/domain';
import { getWorkingTimeRules } from '@cueq/policy';
import { shiftsOfPeople } from '../../application/roster/person-shifts.js';
import { bookedWork, REST_LOOKBACK_MS, restInput, type BookedWork } from './call-out-rest.js';
import { berlinDate, berlinDayBounds } from '../attendance/public.js';
import type { TimeThresholds } from '../policy/public.js';

type ShiftWindow = { id: string; startTime: Date; endTime: Date; shiftType: string };
type ShiftTimes = { startTime: Date; endTime: Date };
type AbsenceDays = {
  id: string;
  assignmentId: string;
  type: string;
  startDate: Date;
  endDate: Date;
};

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
// Absence dates are inclusive calendar days stored at UTC midnight; noon UTC lies inside the Berlin day.
const berlinDayOf = (date: Date) => berlinDayBounds(new Date(date.getTime() + DAY_MS / 2));
/** Shifts further away than this cannot share a work period or a short rest with the new shift. */
const NEIGHBOURHOOD_MS = 3 * DAY_MS;

const neighbourhood = (from: Date, to: Date) => ({
  from: new Date(from.getTime() - NEIGHBOURHOOD_MS),
  to: new Date(to.getTime() + NEIGHBOURHOOD_MS),
});

/** The approved absences and assigned shifts that can matter for shifts within [from, to). */
export function availabilityWindow(from: Date, to: Date) {
  return {
    absences: {
      startDate: { lt: new Date(to.getTime() + DAY_MS) },
      endDate: { gt: new Date(from.getTime() - 2 * DAY_MS) },
    },
    // Shifts and bookings; further back than a working period, for the rest around a call-out.
    shifts: {
      from: new Date(from.getTime() - REST_LOOKBACK_MS),
      to: neighbourhood(from, to).to,
    },
  };
}

/** The approved absence that keeps this appointment of the person away during [from, to). */
export function absenceDuring<T extends AbsenceDays>(
  absences: T[],
  assignmentId: string,
  from: Date,
  to: Date,
): T | undefined {
  return absences.find(
    (absence) =>
      absenceAppliesTo(absence, assignmentId) &&
      berlinDayOf(absence.startDate).dayStart < to &&
      berlinDayOf(absence.endDate).dayEnd > from,
  );
}

/**
 * Judges the plan like recorded work: the first rest that becomes too short through the new shift,
 * or a working day above the daily maximum. A break is not planned, so the statutory one is taken
 * off the planned time unless the gaps between the shifts already provide it.
 */
function workingTimeProblem(
  shift: ShiftWindow,
  others: ShiftTimes[],
  thresholds: TimeThresholds,
): { code: string; message: string } | null {
  const { breakRule } = getWorkingTimeRules(berlinDate(shift.startTime));
  const minRestHours = thresholds.minRestMinutes / 60;
  const maxDailyHours = thresholds.dailyMaxMinutes / 60;
  const group = (shifts: ShiftTimes[]) =>
    groupWorkPeriods(
      mergeWorkIntervals(
        shifts.map(({ startTime, endTime }) => ({
          startMs: startTime.getTime(),
          endMs: endTime.getTime(),
        })),
      ),
      {
        minRestMs: thresholds.minRestMinutes * 60_000,
        minBreakMs: breakRule.minSegmentMinutes * 60_000,
      },
    );
  const key = (rest: ShortRest) => `${rest.previousEndMs}|${rest.nextStartMs}`;
  const existing = new Set(group(others).shortRests.map(key));
  const { periods, shortRests } = group([...others, shift]);

  const deficit = shortRests.find((rest) => !existing.has(key(rest)));
  if (deficit) {
    const hours = Math.floor(((deficit.nextStartMs - deficit.previousEndMs) / HOUR_MS) * 100) / 100;
    return {
      code: 'REST_PERIOD_VIOLATION',
      message: `Rest between shifts is ${hours}h and below ${minRestHours}h.`,
    };
  }
  const startMs = shift.startTime.getTime();
  const period = periods.find((entry) => entry.startMs <= startMs && startMs < entry.endMs);
  if (!period) return null;
  const requiredBreakMs = requiredBreakMinutes(period.workMs / HOUR_MS, breakRule) * 60_000;
  const workMs = period.workMs - Math.max(requiredBreakMs - period.breakMs, 0);
  if (workMs <= maxDailyHours * HOUR_MS) return null;

  const hours = roundToTwo(workMs / HOUR_MS);
  return period.workMs > shift.endTime.getTime() - startMs
    ? {
        code: 'REST_PERIOD_VIOLATION',
        message: `Without ${minRestHours}h of rest between them, these shifts are one working day of ${hours}h, above the maximum of ${maxDailyHours}h.`,
      }
    : {
        code: 'DAILY_WORKING_TIME_EXCEEDED',
        message: `This shift plans ${hours}h of work, above the daily maximum of ${maxDailyHours}h. Shorten it.`,
      };
}

/**
 * The rest that becomes too short through this shift because of call-outs or work already booked.
 * Once the shift has begun, only call-outs count: its own bookings start a few minutes off the plan.
 */
export function restAfterDeploymentProblem(
  shift: ShiftTimes,
  known: { deployments: ShiftTimes[]; bookings: BookedWork[]; shifts: ShiftTimes[] },
  minRestMinutes: number,
): { code: string; message: string } | null {
  const { restRule } = getWorkingTimeRules(berlinDate(shift.startTime));
  const policy = { restRule: { ...restRule, minRestHours: minRestMinutes / 60 } };
  const input = restInput(shift, known);
  const result = evaluateOnCallRestCompliance(input, policy);
  if (result.compliant) return null;
  const { restHoursAfterDeployment: hours, minimumRestHours } = result;
  if (shift.startTime <= new Date()) {
    const withoutCalls = evaluateOnCallRestCompliance({ ...input, deployments: [] }, policy);
    if (!withoutCalls.compliant && withoutCalls.restHoursAfterDeployment === hours) return null;
  }
  return {
    code: 'REST_PERIOD_VIOLATION',
    message: `Rest between this shift and other work is ${hours}h and below ${minimumRestHours}h.`,
  };
}

/**
 * Why a person cannot take a shift: an APPROVED absence overlapping it, a rest below the minimum or
 * a working day above the maximum. Parts of one split shift need no rest between them.
 * REQUESTED absences are not checked. `others` are the person's other assigned shifts nearby.
 */
export function availabilityProblem(
  shift: ShiftWindow,
  known: {
    /** The appointment the shift is planned in. */
    assignmentId: string;
    absences: AbsenceDays[];
    others: ShiftTimes[];
    deployments: ShiftTimes[];
    bookings: BookedWork[];
    thresholds: TimeThresholds;
  },
): { code: string; message: string; absenceId?: string } | null {
  const absence = absenceDuring(known.absences, known.assignmentId, shift.startTime, shift.endTime);
  if (absence) {
    return {
      code: 'ABSENCE_CONFLICT',
      message: 'Person has an approved absence during this shift.',
      absenceId: absence.id,
    };
  }
  const near = neighbourhood(shift.startTime, shift.endTime);
  const others = known.others.filter(
    (other) => other.startTime < near.to && other.endTime > near.from,
  );
  return (
    workingTimeProblem(shift, others, known.thresholds) ??
    restAfterDeploymentProblem(
      shift,
      { deployments: known.deployments, bookings: known.bookings, shifts: known.others },
      known.thresholds.minRestMinutes,
    )
  );
}

/** Loads what availabilityProblem needs for one person and shift and rejects on a problem. */
export async function assertPersonAvailableForShift(
  tx: Pick<
    Prisma.TransactionClient,
    'absence' | 'booking' | 'shiftAssignment' | 'onCallDeployment'
  >,
  person: { personId: string; assignmentId: string },
  shift: ShiftWindow,
  thresholds: TimeThresholds,
): Promise<void> {
  const { personId, assignmentId } = person;
  const window = availabilityWindow(shift.startTime, shift.endTime);
  // One query with 1 day of slack; the exact Berlin-day overlap is refined in memory.
  const absences = await tx.absence.findMany({
    where: { personId, status: AbsenceStatus.APPROVED, ...window.absences },
    select: { id: true, assignmentId: true, type: true, startDate: true, endDate: true },
  });
  const assigned = await shiftsOfPeople(tx, {
    personIds: [personId],
    ...window.shifts,
    excludeShiftId: shift.id,
  });
  const deployments = await tx.onCallDeployment.findMany({
    where: {
      personId,
      startTime: { lt: window.shifts.to },
      endTime: { gt: window.shifts.from },
    },
    select: { startTime: true, endTime: true },
  });
  const bookings = await bookedWork(tx, { personIds: [personId], ...window.shifts });
  const problem = availabilityProblem(shift, {
    bookings,
    deployments,
    assignmentId,
    absences,
    others: assigned.map((assignment) => assignment.shift),
    thresholds,
  });
  if (problem) throw new ConflictException(problem);
}
