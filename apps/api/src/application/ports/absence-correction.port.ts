/** Absence-owned change of an absence inside an approved post-close correction. */
import type { Absence, Prisma } from '@cueq/database';
import type { ClosingAbsenceCorrection } from '@cueq/contracts';

export const ABSENCE_CORRECTION_PORT = Symbol('ABSENCE_CORRECTION_PORT');

export interface ChangedAbsenceDays {
  organizationUnitId: string;
  from: Date;
  to: Date;
}

export interface AbsenceCorrectionInput {
  actorId: string;
  personId: string;
  change: ClosingAbsenceCorrection['change'];
  reason: string;
  /** Called before anything is written; throws if these days may not change. */
  checkDays: (days: ChangedAbsenceDays[]) => Promise<void>;
}

export interface AbsenceCorrectionPort {
  correct(
    tx: Prisma.TransactionClient,
    input: AbsenceCorrectionInput,
  ): Promise<{ absence: Absence; assignmentId: string; from: Date; to: Date }>;
}
