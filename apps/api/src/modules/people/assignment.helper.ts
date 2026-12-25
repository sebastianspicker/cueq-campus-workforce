/** Resolves appointments and effective terms without granting cross-person access. */
import { isDeepStrictEqual } from 'node:util';
import {
  BadRequestException,
  ConflictException,
  HttpException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { EmploymentAssignment, Prisma } from '@cueq/database';
import { EmploymentTermsError, resolveEmploymentTermsForInterval } from '@cueq/domain';
import { PrismaService } from '../../persistence/prisma.service.js';

type AssignmentClient = Pick<Prisma.TransactionClient, 'employmentAssignment' | 'employmentTerm'>;
type Term = Prisma.EmploymentTermGetPayload<{
  include: { employmentGroup: true; holidayCalendar: true; workTimeModel: true };
}>;
export type ResolvedEmployment = {
  assignment: EmploymentAssignment;
  term: Term;
  terms: Term[];
  organizationUnitId: string;
  supervisorId: string | null;
  /** Set when the terms were taken from the start of the interval; a later check does the same. */
  termsAtStart?: boolean;
};
/**
 * A booking, shift or rotation needs the appointment and its unit, so a night over a change of
 * terms belongs to the terms at its start. Absences and accounts need one set of terms throughout.
 */
export type ResolveOptions = { termsAtStart?: boolean };
type EmploymentInterval = ResolveOptions & {
  personId: string;
  from: Date;
  to?: Date;
  assignmentId?: string;
};

function configuration(term: Term) {
  return {
    organizationUnitId: term.organizationUnitId,
    supervisorId: term.supervisorId,
    workTimeModelId: term.workTimeModelId,
    weeklyHours: term.weeklyHours?.toString() ?? null,
    dailyTargetHours: term.dailyTargetHours?.toString() ?? null,
    workingDays: [...term.workingDays].sort(),
    employmentGroupId: term.employmentGroupId,
    holidayCalendarId: term.holidayCalendarId,
    policyReferences: term.policyReferences,
  };
}

function employmentCovers(assignment: EmploymentAssignment, from: Date, to?: Date): boolean {
  const start = assignment.employmentStartDate?.getTime() ?? -Infinity;
  // Employment end dates retain the existing inclusive calendar-date meaning.
  const end = assignment.employmentEndDate
    ? Date.parse(assignment.employmentEndDate.toISOString().slice(0, 10)) + 86_400_000
    : Infinity;
  return start <= from.getTime() && from.getTime() < end && (!to || to.getTime() <= end);
}

function groupBy<T>(items: T[], keyOf: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const group = groups.get(keyOf(item));
    if (group) group.push(item);
    else groups.set(keyOf(item), [item]);
  }
  return groups;
}

function assertInterval(from: Date, to?: Date) {
  if (!Number.isFinite(from.getTime()) || (to && (!Number.isFinite(to.getTime()) || to < from))) {
    throw new BadRequestException('Invalid employment interval.');
  }
}

/** The last UTC calendar day an interval touches; employment end dates include that day. */
function lastEmploymentDay(from: Date, to?: Date): Date {
  const lastInstant = to && to > from ? new Date(to.getTime() - 1) : from;
  return new Date(lastInstant.toISOString().slice(0, 10));
}

function assertCovers(assignment: EmploymentAssignment, from: Date, to?: Date) {
  if (!employmentCovers(assignment, from, to)) {
    throw new ConflictException({
      code: 'ASSIGNMENT_NOT_EFFECTIVE',
      message: 'Appointment does not cover the requested interval.',
    });
  }
}

function onlyAssignment(assignments: EmploymentAssignment[]): EmploymentAssignment {
  const [assignment, second] = assignments;
  if (!assignment) throw new NotFoundException('No eligible employment assignment.');
  if (second) {
    throw new ConflictException({
      code: 'ASSIGNMENT_REQUIRED',
      message: 'Select an appointment for this request.',
    });
  }
  return assignment;
}

/** Applies the terms that overlap the interval; they must cover it with one configuration. */
function resolveTerms(
  assignment: EmploymentAssignment,
  terms: Term[],
  from: Date,
  to?: Date,
): ResolvedEmployment {
  if (terms.length > 100)
    throw new BadRequestException('Split requests covering more than 100 term versions.');
  try {
    const selected = resolveEmploymentTermsForInterval(
      terms.map((term) => ({
        ...term,
        original: term,
        effectiveFrom: term.effectiveFrom?.toISOString() ?? null,
        effectiveTo: term.effectiveTo?.toISOString() ?? null,
      })),
      from.toISOString(),
      to && to > from ? to.toISOString() : undefined,
      (left, right) =>
        isDeepStrictEqual(configuration(left.original), configuration(right.original)),
    ).map((selectedTerm) => selectedTerm.original);
    const term = selected[0];
    if (!term) throw new ConflictException('No effective appointment term.');
    return {
      assignment,
      term,
      terms: selected,
      organizationUnitId: term.organizationUnitId,
      supervisorId: term.supervisorId,
    };
  } catch (error) {
    if (error instanceof EmploymentTermsError) {
      throw new ConflictException({
        code: error.code,
        message:
          'Appointment terms do not cover this interval consistently. Split the request at the terms boundary.',
      });
    }
    throw error;
  }
}

@Injectable()
export class AssignmentHelper {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /** Infer only one eligible appointment; callers authorize the target person first. */
  async selectAssignment(
    personId: string,
    assignmentId?: string,
    tx: AssignmentClient = this.prisma,
    at?: Date,
    until?: Date,
  ): Promise<EmploymentAssignment> {
    if (assignmentId) {
      const assignment = await tx.employmentAssignment.findFirst({
        where: { id: assignmentId, personId },
      });
      if (!assignment) throw new NotFoundException('Employment assignment not found.');
      if (at) assertCovers(assignment, at, until);
      return assignment;
    }
    const assignments = await tx.employmentAssignment.findMany({
      where: {
        personId,
        ...(at
          ? {
              AND: [
                { OR: [{ employmentStartDate: null }, { employmentStartDate: { lte: at } }] },
                {
                  OR: [
                    { employmentEndDate: null },
                    { employmentEndDate: { gte: lastEmploymentDay(at, until) } },
                  ],
                },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: 2,
    });
    return onlyAssignment(assignments);
  }

  /** Resolve again after acquiring the person write lock for every mutation. */
  async resolveInterval(
    personId: string,
    from: Date,
    to?: Date,
    assignmentId?: string,
    tx: AssignmentClient = this.prisma,
    options: ResolveOptions = {},
  ): Promise<ResolvedEmployment> {
    assertInterval(from, to);
    const assignment = await this.selectAssignment(personId, assignmentId, tx, from, to);
    assertCovers(assignment, from, to);
    const termsTo = options.termsAtStart ? undefined : to;
    const terms = await tx.employmentTerm.findMany({
      where: {
        assignmentId: assignment.id,
        AND: [
          {
            OR: [
              { effectiveFrom: null },
              { effectiveFrom: termsTo && termsTo > from ? { lt: termsTo } : { lte: from } },
            ],
          },
          { OR: [{ effectiveTo: null }, { effectiveTo: { gt: from } }] },
        ],
      },
      include: { employmentGroup: true, holidayCalendar: true, workTimeModel: true },
      orderBy: [{ effectiveFrom: { sort: 'asc', nulls: 'first' } }, { id: 'asc' }],
      take: 101,
    });
    const resolved = resolveTerms(assignment, terms, from, termsTo);
    return options.termsAtStart ? { ...resolved, termsAtStart: true } : resolved;
  }

  /**
   * Applies the rules of resolveInterval to any number of intervals with two queries.
   * An interval that cannot be resolved yields its error, so one of them never fails the others.
   */
  async resolveIntervals(
    intervals: EmploymentInterval[],
    tx: AssignmentClient = this.prisma,
  ): Promise<Array<ResolvedEmployment | HttpException>> {
    if (intervals.length === 0) return [];
    const assignmentsByPerson = groupBy(
      await tx.employmentAssignment.findMany({
        where: { personId: { in: [...new Set(intervals.map(({ personId }) => personId))] } },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
      ({ personId }) => personId,
    );
    const assignmentIds = [...assignmentsByPerson.values()].flat().map(({ id }) => id);
    const termsByAssignment = groupBy(
      await tx.employmentTerm.findMany({
        where: { assignmentId: { in: assignmentIds } },
        include: { employmentGroup: true, holidayCalendar: true, workTimeModel: true },
        orderBy: [{ effectiveFrom: { sort: 'asc', nulls: 'first' } }, { id: 'asc' }],
      }),
      ({ assignmentId }) => assignmentId,
    );

    return intervals.map(({ personId, from, to, assignmentId, termsAtStart }) => {
      try {
        assertInterval(from, to);
        const assignments = assignmentsByPerson.get(personId) ?? [];
        const lastDay = lastEmploymentDay(from, to);
        const assignment = onlyAssignment(
          assignments.filter((candidate) =>
            assignmentId
              ? candidate.id === assignmentId
              : (!candidate.employmentStartDate || candidate.employmentStartDate <= from) &&
                (!candidate.employmentEndDate || candidate.employmentEndDate >= lastDay),
          ),
        );
        assertCovers(assignment, from, to);
        const termsTo = termsAtStart ? undefined : to;
        const terms = (termsByAssignment.get(assignment.id) ?? []).filter(
          ({ effectiveFrom, effectiveTo }) =>
            (!effectiveFrom ||
              (termsTo && termsTo > from ? effectiveFrom < termsTo : effectiveFrom <= from)) &&
            (!effectiveTo || effectiveTo > from),
        );
        const resolved = resolveTerms(assignment, terms, from, termsTo);
        return termsAtStart ? { ...resolved, termsAtStart } : resolved;
      } catch (error) {
        if (error instanceof HttpException) return error;
        throw error;
      }
    });
  }

  /** Whether both results name the same appointment with the same terms. */
  isSameEmployment(left: ResolvedEmployment, right: ResolvedEmployment): boolean {
    return (
      left.assignment.id === right.assignment.id &&
      isDeepStrictEqual(configuration(left.term), configuration(right.term))
    );
  }

  async assertUnchanged(
    tx: AssignmentClient,
    expected: ResolvedEmployment,
    from: Date,
    to?: Date,
  ): Promise<ResolvedEmployment> {
    const current = await this.resolveInterval(
      expected.assignment.personId,
      from,
      to,
      expected.assignment.id,
      tx,
      { termsAtStart: expected.termsAtStart },
    );
    if (!this.isSameEmployment(current, expected)) {
      throw new ConflictException({
        code: 'ASSIGNMENT_CHANGED',
        message: 'Appointment terms changed; retry the request.',
        retryable: true,
      });
    }
    return current;
  }
}
