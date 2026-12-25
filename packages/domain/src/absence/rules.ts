/** Who an absence applies to, and what work on such a day means. */

/** Nobody is fit for one appointment only; all other absences are granted per appointment. */
const PERSON_WIDE: ReadonlySet<string> = new Set(['SICK', 'PARENTAL']);

/** A person can fall ill during the day, and is expected to work on a trip or in a training. */
const ALLOWS_WORK: ReadonlySet<string> = new Set(['SICK', 'TRAVEL', 'TRAINING']);

/** Time off that is paid for with saved hours. */
const PAID_FROM_BALANCE: ReadonlySet<string> = new Set(['COMP_TIME', 'FLEX_DAY']);

export function isPersonWideAbsence(type: string): boolean {
  return PERSON_WIDE.has(type);
}

export function absenceAppliesTo(
  absence: { type: string; assignmentId: string },
  assignmentId: string,
): boolean {
  return isPersonWideAbsence(absence.type) || absence.assignmentId === assignmentId;
}

export function allowsWorkDuringAbsence(type: string): boolean {
  return ALLOWS_WORK.has(type);
}

/**
 * Target of one day of absence. Time off in lieu keeps it, so the balance goes down. A day of
 * sickness is met by what was worked before going home. Every other absence removes it.
 */
export function absenceDayTarget(type: string, target: number, worked: () => number): number {
  if (PAID_FROM_BALANCE.has(type)) return target;
  return type === 'SICK' ? Math.min(target, worked()) : 0;
}
