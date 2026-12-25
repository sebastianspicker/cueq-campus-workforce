/** Attendance-owned time-account lifecycle used by closing orchestration. */
import type { Prisma } from '@cueq/database';

export const TIME_ACCOUNTS_PORT = Symbol('TIME_ACCOUNTS_PORT');

export type TimeAccountClosingPeriod = {
  id: string;
  organizationUnitId: string | null;
  periodStart: Date;
  periodEnd: Date;
};

export type TimeAccountReadClient = Pick<
  Prisma.TransactionClient,
  'employmentAssignment' | 'booking' | 'absence' | 'timeAccount'
>;

type MissingTimeAccountReason = 'NO_ACCOUNT' | 'OUTDATED_ACCOUNT' | 'INCOMPATIBLE_ACCOUNT';

export type MissingTimeAccount = {
  /** One of the account reasons, or the error code of an appointment that cannot be planned. */
  reason: MissingTimeAccountReason | (string & {});
  message?: string;
  personId: string;
  assignmentId: string;
  periodStart: Date;
  periodEnd: Date;
};

/** A stored account that matches the plan: what the export writes. */
export type ClosingAccount = {
  personId: string;
  assignmentId: string;
  periodStart: Date;
  periodEnd: Date;
  targetHours: { toString(): string };
  actualHours: { toString(): string };
  balance: { toString(): string };
  overtimeHours: { toString(): string };
};

/** A stored account of the period for which no appointment records time any more. */
export type OutsidePlanAccount = {
  accountId: string;
  personId: string;
  assignmentId: string;
  periodStart: Date;
  periodEnd: Date;
  overtimeHours: number;
};

export type ClosingPlanReview = {
  missing: MissingTimeAccount[];
  /** Not exported; preparing discards them unless overtime was approved on them. */
  outsidePlan: OutsidePlanAccount[];
  /** Appointments with a planned target in the period, without those exempt from recording. */
  expectsBookings: Set<string>;
  /** Per appointment the dates on which work is planned. */
  expectedDays: Map<string, string[]>;
};

export interface TimeAccountsPort {
  /** Read only: callers that decide something take the employment population lock first. */
  reviewForClosing(
    tx: TimeAccountReadClient,
    period: TimeAccountClosingPeriod,
  ): Promise<ClosingPlanReview>;
  prepareClosingPeriod(
    actorId: string,
    closingPeriodId: string,
  ): Promise<{ closingPeriodId: string; created: number; existing: number; discarded: number }>;
  listMissingForClosing(
    tx: TimeAccountReadClient,
    period: TimeAccountClosingPeriod,
  ): Promise<MissingTimeAccount[]>;
  countMissingForClosing(
    tx: TimeAccountReadClient,
    period: TimeAccountClosingPeriod,
  ): Promise<number>;
  /** Returns exactly the accounts of the plan, or refuses. */
  assertCompleteForClosing(
    tx: TimeAccountReadClient,
    period: TimeAccountClosingPeriod,
  ): Promise<ClosingAccount[]>;
}
