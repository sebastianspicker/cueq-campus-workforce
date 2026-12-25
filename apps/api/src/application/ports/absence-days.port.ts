/** Absence-owned recount of stored leave days after a contract change. */
import type { Prisma } from '@cueq/database';

export const ABSENCE_DAYS_PORT = Symbol('ABSENCE_DAYS_PORT');

export interface AbsenceDaysInput {
  actorId: string;
  assignmentId: string;
  /** Only absences that start on or after this day are counted again. */
  from: Date;
  workingDays: number[];
  holidayCalendar: { holidayDates: string[]; region: string | null };
}

export interface RecountedAbsence {
  id: string;
  startDate: Date;
  endDate: Date;
  previousDays: number;
  days: number;
}

export interface AbsenceDaysPort {
  /** Returns the absences whose number of days changed. The caller holds the person lock. */
  recount(tx: Prisma.TransactionClient, input: AbsenceDaysInput): Promise<RecountedAbsence[]>;
}
