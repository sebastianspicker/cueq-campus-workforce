/** Coordinates roster lifecycle operations and delegates guarded shift work. */
import {
  BadRequestException,
  ForbiddenException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Role, RosterStatus, type Prisma } from '@cueq/database';
import {
  AssignmentContextSchema,
  CreateRosterSchema,
  OwnShiftsQuerySchema,
  RosterChangeQuerySchema,
  RosterListQuerySchema,
} from '@cueq/contracts';
import {
  INBOX_NOTIFICATIONS_PORT,
  type InboxNotificationsPort,
} from '../../application/ports/inbox-notifications.port.js';
import { shiftsOfPeople } from '../../application/roster/person-shifts.js';
import { rosterWindow } from '../../application/roster/plan-vs-actual-coverage.js';
import { cursorPage, cursorWhere } from '../../persistence/queries/cursor-page.js';
import { TimeThresholdPolicyHelper } from '../policy/public.js';
import { notifyRosterPeople } from './roster-notifications.js';
import { rosterConflicts } from './roster-publish-check.js';
import { PrismaService } from '../../persistence/prisma.service.js';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import { APPROVAL_ROLES, AssignmentHelper, PersonHelper, HR_LIKE_ROLES } from '../people/public.js';
import { AuditHelper } from '../audit/public.js';
import { ClosingLockHelper } from '../../platform/transactions/closing-lock.helper.js';
import { RosterShiftHelper } from './roster-shift.helper.js';
import { RosterAssignmentHelper } from './roster-assignment.helper.js';
import { RosterQueryHelper } from './roster-query.helper.js';
import {
  lockOrganizationRosterWrites,
  lockPersonWrites,
  lockRosterWrites,
} from '../../platform/transactions/transaction-lock.helper.js';
import { parseRequest } from '../../platform/http/validation/zod-validation.pipe.js';
import { berlinDate } from '../attendance/public.js';

const DAY_MS = 86_400_000;

/** What publication checks and reports about each assignment. */
const ROSTER_PUBLISH_INCLUDE = {
  shifts: {
    include: {
      assignments: {
        select: {
          id: true,
          personId: true,
          assignmentId: true,
          person: { select: { firstName: true, lastName: true } },
        },
      },
    },
    orderBy: { startTime: 'asc' as const },
  },
} satisfies Prisma.RosterInclude;

const ROSTER_DETAIL_INCLUDE = {
  organizationUnit: { select: { name: true } },
  shifts: {
    include: {
      assignments: {
        include: {
          person: {
            select: { firstName: true, lastName: true },
          },
        },
      },
    },
    orderBy: { startTime: 'asc' as const },
  },
} satisfies Prisma.RosterInclude;

/**
 * Coordinates roster lifecycle operations and delegates shift writes to lock-aware helpers.
 * Roster changes remain constrained by organization visibility and closed-period protections.
 */
@Injectable()
export class RosterDomainService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PersonHelper) private readonly personHelper: PersonHelper,
    @Inject(AssignmentHelper)
    private readonly employmentAssignmentHelper: AssignmentHelper,
    @Inject(AuditHelper) private readonly auditHelper: AuditHelper,
    @Inject(ClosingLockHelper) private readonly closingLockHelper: ClosingLockHelper,
    @Inject(RosterShiftHelper) private readonly shiftHelper: RosterShiftHelper,
    @Inject(RosterAssignmentHelper) private readonly assignmentHelper: RosterAssignmentHelper,
    @Inject(RosterQueryHelper) private readonly queryHelper: RosterQueryHelper,
    @Inject(TimeThresholdPolicyHelper) private readonly thresholds: TimeThresholdPolicyHelper,
    @Inject(INBOX_NOTIFICATIONS_PORT) private readonly notifications: InboxNotificationsPort,
  ) {}

  private assertCanReadRoster(
    user: AuthenticatedIdentity,
    actorOuId: string,
    rosterOuId: string,
    rosterStatus: RosterStatus,
  ) {
    if (HR_LIKE_ROLES.has(user.role)) {
      return;
    }
    if (actorOuId !== rosterOuId) {
      throw new ForbiddenException('Roster access is limited to the same organization unit.');
    }
    if (user.role === Role.TEAM_LEAD && rosterStatus !== RosterStatus.PUBLISHED) {
      throw new ForbiddenException('Team leads may only read published rosters.');
    }
  }

  private detailFor(user: AuthenticatedIdentity) {
    return { showAbsences: APPROVAL_ROLES.has(user.role) };
  }

  async createRoster(user: AuthenticatedIdentity, payload: unknown) {
    const actor = await this.personHelper.personForUser(user);
    const parsed = parseRequest(CreateRosterSchema, payload);

    this.shiftHelper.assertCanWriteRoster(
      user,
      actor.organizationUnitId,
      parsed.organizationUnitId,
    );

    const closingAttempt = {
      actorId: actor.id,
      organizationUnitId: parsed.organizationUnitId,
      from: new Date(parsed.periodStart),
      to: new Date(parsed.periodEnd),
      attemptedAction: 'ROSTER_CREATE',
      entityType: 'Roster',
      entityId: `${parsed.organizationUnitId}:${parsed.periodStart}`,
    };
    await this.closingLockHelper.assertClosingPeriodUnlockedForRange(closingAttempt);

    const periodStart = new Date(parsed.periodStart);
    const periodEnd = new Date(parsed.periodEnd);
    const roster = await this.prisma
      .$transaction(async (tx) => {
        await this.closingLockHelper.assertClosingPeriodUnlockedForRangeInTransaction(
          {
            organizationUnitId: parsed.organizationUnitId,
            from: periodStart,
            to: periodEnd,
          },
          tx,
        );
        await lockOrganizationRosterWrites(tx, parsed.organizationUnitId);

        const overlap = await tx.roster.findFirst({
          where: {
            organizationUnitId: parsed.organizationUnitId,
            periodStart: { lt: periodEnd },
            periodEnd: { gt: periodStart },
            status: { in: ['DRAFT', 'PUBLISHED'] },
          },
          select: { id: true },
        });

        if (overlap) {
          throw new BadRequestException(
            'A roster already exists for the given overlapping period.',
          );
        }

        const created = await tx.roster.create({
          data: {
            organizationUnitId: parsed.organizationUnitId,
            periodStart,
            periodEnd,
            status: 'DRAFT',
          },
          include: ROSTER_DETAIL_INCLUDE,
        });

        await this.auditHelper.appendAudit(
          {
            actorId: actor.id,
            action: 'ROSTER_CREATED',
            entityType: 'Roster',
            entityId: created.id,
            after: {
              organizationUnitId: created.organizationUnitId,
              periodStart: created.periodStart.toISOString(),
              periodEnd: created.periodEnd.toISOString(),
              status: created.status,
            },
          },
          tx,
        );

        return created;
      })
      .catch((error: unknown) =>
        this.closingLockHelper.rethrowWithDurableClosingAudit(error, closingAttempt),
      );

    return this.queryHelper.toRosterDetail(roster, this.detailFor(user));
  }

  async rosterById(user: AuthenticatedIdentity, rosterId: string) {
    const actor = await this.personHelper.personForUser(user);
    const roster = await this.prisma.roster.findUnique({
      where: { id: rosterId },
      include: ROSTER_DETAIL_INCLUDE,
    });

    if (!roster) {
      throw new NotFoundException('Roster not found.');
    }

    this.assertCanReadRoster(
      user,
      actor.organizationUnitId,
      roster.organizationUnitId,
      roster.status,
    );
    return this.queryHelper.toRosterDetail(roster, this.detailFor(user));
  }

  async rosterMemberAssignmentOptions(
    user: AuthenticatedIdentity,
    rosterId: string,
    personId: string,
    query: unknown,
  ) {
    const actor = await this.personHelper.personForUser(user);
    const roster = await this.prisma.roster.findUnique({
      where: { id: rosterId },
      select: {
        organizationUnitId: true,
        periodStart: true,
        periodEnd: true,
        status: true,
      },
    });
    if (!roster) throw new NotFoundException('Roster not found.');
    this.assertCanReadRoster(
      user,
      actor.organizationUnitId,
      roster.organizationUnitId,
      roster.status,
    );
    return this.queryHelper.memberAssignmentOptions(roster, personId, query);
  }

  async publishRoster(user: AuthenticatedIdentity, rosterId: string) {
    const actor = await this.personHelper.personForUser(user);
    const roster = await this.prisma.roster.findUnique({
      where: { id: rosterId },
      include: { shifts: { select: { startTime: true, endTime: true } } },
    });

    if (!roster) {
      throw new NotFoundException('Roster not found.');
    }

    this.shiftHelper.assertCanWriteRoster(
      user,
      actor.organizationUnitId,
      roster.organizationUnitId,
    );
    this.shiftHelper.assertRosterIsDraft(roster.status);
    const closingAttempt = {
      actorId: actor.id,
      organizationUnitId: roster.organizationUnitId,
      ...rosterWindow(roster),
      attemptedAction: 'ROSTER_PUBLISH',
      entityType: 'Roster',
      entityId: roster.id,
    };
    await this.closingLockHelper.assertClosingPeriodUnlockedForRange(closingAttempt);

    const updated = await this.prisma
      .$transaction(
        async (tx) => {
          await lockRosterWrites(tx, [rosterId]);
          const current = await tx.roster.findUnique({
            where: { id: rosterId },
            include: ROSTER_PUBLISH_INCLUDE,
          });

          if (!current) {
            throw new NotFoundException('Roster not found.');
          }

          this.shiftHelper.assertCanWriteRoster(
            user,
            actor.organizationUnitId,
            current.organizationUnitId,
          );
          this.shiftHelper.assertRosterIsDraft(current.status);
          await this.closingLockHelper.assertClosingPeriodUnlockedForRangeInTransaction(
            { organizationUnitId: current.organizationUnitId, ...rosterWindow(current) },
            tx,
          );
          if (current.shifts.length === 0) {
            throw new BadRequestException({
              code: 'ROSTER_EMPTY',
              message: 'The roster has no shifts. Add shifts before publishing it.',
            });
          }

          const assignedPersonIds = current.shifts.flatMap((shift) =>
            shift.assignments.map((assignment) => assignment.personId),
          );
          await lockPersonWrites(tx, assignedPersonIds);
          this.assertNoConflicts(
            await rosterConflicts(
              { assignmentHelper: this.employmentAssignmentHelper, thresholds: this.thresholds },
              tx,
              current,
            ),
          );

          const currentShortfalls = current.shifts
            .map((shift) => {
              const assigned = shift.assignments.length;
              const shortfall = Math.max(shift.minStaffing - assigned, 0);
              return {
                shiftId: shift.id,
                startTime: shift.startTime.toISOString(),
                shiftType: shift.shiftType,
                required: shift.minStaffing,
                assigned,
                shortfall,
              };
            })
            .filter((entry) => entry.shortfall > 0);

          if (currentShortfalls.length > 0) {
            throw new BadRequestException({
              message: 'Cannot publish roster due to staffing shortfalls.',
              shortfalls: currentShortfalls,
            });
          }

          const published = await tx.roster.update({
            where: { id: current.id },
            data: { status: 'PUBLISHED', publishedAt: new Date() },
          });

          await this.auditHelper.appendAudit(
            {
              actorId: actor.id,
              action: 'ROSTER_PUBLISHED',
              entityType: 'Roster',
              entityId: published.id,
              before: { status: current.status },
              after: {
                status: published.status,
                publishedAt: published.publishedAt?.toISOString() ?? null,
              },
            },
            tx,
          );
          await notifyRosterPeople(
            this.notifications,
            tx,
            published.id,
            assignedPersonIds,
            'ROSTER_PUBLISHED',
          );

          return published;
        },
        { timeout: 60_000, maxWait: 10_000 },
      )
      .catch((error: unknown) =>
        this.closingLockHelper.rethrowWithDurableClosingAudit(error, closingAttempt),
      );

    return {
      id: updated.id,
      status: updated.status,
      publishedAt: updated.publishedAt?.toISOString() ?? null,
    };
  }

  /** Names everyone in the way at once, so the planner does not find them one publish at a time. */
  private assertNoConflicts(conflicts: Awaited<ReturnType<typeof rosterConflicts>>) {
    if (conflicts.length === 0) return;
    const named = conflicts
      .slice(0, 5)
      .map(
        (conflict) =>
          `${conflict.firstName} ${conflict.lastName}, ${berlinDate(new Date(conflict.from))}: ${conflict.message}`,
      );
    throw new ConflictException({
      code: 'ROSTER_PUBLISH_CONFLICTS',
      message: `Cannot publish: ${conflicts.length} assignment(s) need to be changed. ${named.join(' ')}`,
      // Clients accept at most 300 records.
      conflicts: conflicts.slice(0, 300),
    });
  }

  async currentRoster(user: AuthenticatedIdentity, query: unknown = {}) {
    const person = await this.personHelper.personForUser(user);
    const { assignmentId } = parseRequest(AssignmentContextSchema, query);
    const now = new Date();
    const employment = await this.employmentAssignmentHelper.resolveInterval(
      person.id,
      now,
      undefined,
      assignmentId,
    );

    const roster = await this.prisma.roster.findFirst({
      where: {
        organizationUnitId: employment.organizationUnitId,
        status: 'PUBLISHED',
        periodStart: { lte: now },
        periodEnd: { gte: now },
      },
      // Adjacent periods share an instant; the newer one is the current one.
      orderBy: { periodStart: 'desc' },
      include: ROSTER_DETAIL_INCLUDE,
    });

    if (!roster) {
      throw new NotFoundException('No current roster found for this organization unit.');
    }

    return this.queryHelper.toRosterDetail(roster, this.detailFor(user));
  }

  /** The caller's own shifts in published rosters, across all appointments. */
  async ownShifts(user: AuthenticatedIdentity, query: unknown) {
    const person = await this.personHelper.personForUser(user);
    const parsed = parseRequest(OwnShiftsQuerySchema, query);
    const from = parsed.from ? new Date(parsed.from) : new Date();
    const to = parsed.to ? new Date(parsed.to) : new Date(from.getTime() + 93 * DAY_MS);
    if (to <= from || to.getTime() - from.getTime() > 366 * DAY_MS) {
      throw new BadRequestException('Choose a range of at most 366 days with to after from.');
    }
    const assigned = await shiftsOfPeople(this.prisma, {
      personIds: [person.id],
      from,
      to,
      publishedOnly: true,
    });
    return {
      items: assigned.map(({ assignmentId, shift }) => ({
        shiftId: shift.id,
        rosterId: shift.rosterId,
        assignmentId,
        organizationUnitId: shift.roster.organizationUnitId,
        organizationUnitName: shift.roster.organizationUnit.name,
        startTime: shift.startTime.toISOString(),
        endTime: shift.endTime.toISOString(),
        shiftType: shift.shiftType,
      })),
    };
  }

  /** Newest period first. Planners see their unit, team leads its published rosters. */
  async listRosters(user: AuthenticatedIdentity, query: unknown) {
    const actor = await this.personHelper.personForUser(user);
    const parsed = parseRequest(RosterListQuerySchema, query);
    const isHrLike = HR_LIKE_ROLES.has(user.role);
    if (
      !isHrLike &&
      parsed.organizationUnitId &&
      parsed.organizationUnitId !== actor.organizationUnitId
    ) {
      throw new ForbiddenException('Roster access is limited to the same organization unit.');
    }
    const publishedOnly = user.role === Role.TEAM_LEAD;
    if (publishedOnly && parsed.status && parsed.status !== RosterStatus.PUBLISHED) {
      return { items: [], nextCursor: null };
    }
    const rows = await this.prisma.roster.findMany({
      where: {
        organizationUnitId: isHrLike ? parsed.organizationUnitId : actor.organizationUnitId,
        status: publishedOnly ? RosterStatus.PUBLISHED : parsed.status,
        periodEnd: parsed.from ? { gt: new Date(parsed.from) } : undefined,
        periodStart: parsed.to ? { lt: new Date(parsed.to) } : undefined,
        ...cursorWhere('periodStart', parsed.cursor, 'desc'),
      },
      orderBy: [{ periodStart: 'desc' }, { id: 'desc' }],
      take: parsed.limit + 1,
      include: {
        organizationUnit: { select: { name: true } },
        _count: { select: { shifts: true } },
      },
    });
    return cursorPage(
      rows,
      parsed.limit,
      'periodStart',
      (row) => row.periodStart,
      (row) => ({
        id: row.id,
        organizationUnitId: row.organizationUnitId,
        organizationUnitName: row.organizationUnit.name,
        periodStart: row.periodStart.toISOString(),
        periodEnd: row.periodEnd.toISOString(),
        status: row.status,
        publishedAt: row.publishedAt?.toISOString() ?? null,
        shiftCount: row._count.shifts,
      }),
    );
  }

  /**
   * Removes a draft, or a roster without any shift, so its period can be planned again. Time booked
   * on a shift keeps the roster.
   */
  async deleteRoster(user: AuthenticatedIdentity, rosterId: string, query: unknown = {}) {
    const actor = await this.personHelper.personForUser(user);
    const { reason } = parseRequest(RosterChangeQuerySchema, query);
    const include = {
      shifts: {
        select: { startTime: true, endTime: true, _count: { select: { bookings: true } } },
      },
    };
    const roster = await this.prisma.roster.findUnique({ where: { id: rosterId }, include });
    if (!roster) throw new NotFoundException('Roster not found.');
    this.shiftHelper.assertCanWriteRoster(
      user,
      actor.organizationUnitId,
      roster.organizationUnitId,
    );
    // Only shifts are time that a closed month could depend on; an empty roster touches none.
    const shiftTimes = roster.shifts.length
      ? {
          from: new Date(Math.min(...roster.shifts.map((shift) => shift.startTime.getTime()))),
          to: new Date(Math.max(...roster.shifts.map((shift) => shift.endTime.getTime()))),
        }
      : null;
    const closingAttempt = {
      actorId: actor.id,
      organizationUnitId: roster.organizationUnitId,
      from: shiftTimes?.from ?? roster.periodStart,
      to: shiftTimes?.to ?? roster.periodEnd,
      attemptedAction: 'ROSTER_DELETE',
      entityType: 'Roster',
      entityId: roster.id,
    };
    if (shiftTimes) {
      await this.closingLockHelper.assertClosingPeriodUnlockedForRange(closingAttempt);
    }

    await this.prisma
      .$transaction(async (tx) => {
        await lockRosterWrites(tx, [rosterId]);
        const current = await tx.roster.findUnique({ where: { id: rosterId }, include });
        if (!current) throw new NotFoundException('Roster not found.');
        if (current.status !== 'DRAFT' && current.shifts.length > 0) {
          throw new ConflictException({
            code: 'ROSTER_NOT_DELETABLE',
            message:
              'Only drafts and rosters without shifts can be deleted. Remove future shifts one by one.',
          });
        }
        if (current.shifts.some((shift) => shift._count.bookings > 0)) {
          throw new ConflictException({
            code: 'ROSTER_HAS_BOOKINGS',
            message: 'Time is booked on shifts of this roster, so it cannot be deleted.',
          });
        }
        if (current.shifts.length > 0) {
          await this.closingLockHelper.assertClosingPeriodUnlockedForRangeInTransaction(
            {
              organizationUnitId: current.organizationUnitId,
              from: closingAttempt.from,
              to: closingAttempt.to,
            },
            tx,
          );
        }
        await tx.shiftAssignment.deleteMany({ where: { shift: { rosterId } } });
        await tx.shift.deleteMany({ where: { rosterId } });
        await tx.roster.delete({ where: { id: rosterId } });
        await this.auditHelper.appendAudit(
          {
            actorId: actor.id,
            action: 'ROSTER_DELETED',
            entityType: 'Roster',
            entityId: rosterId,
            before: {
              organizationUnitId: current.organizationUnitId,
              periodStart: current.periodStart.toISOString(),
              periodEnd: current.periodEnd.toISOString(),
              status: current.status,
              shiftCount: current.shifts.length,
            },
            reason,
          },
          tx,
        );
      })
      .catch((error: unknown) =>
        this.closingLockHelper.rethrowWithDurableClosingAudit(error, closingAttempt),
      );

    return { deleted: true, rosterId };
  }

  async rosterPlanVsActual(user: AuthenticatedIdentity, rosterId: string) {
    const actor = await this.personHelper.personForUser(user);
    const roster = await this.prisma.roster.findUnique({
      where: { id: rosterId },
      include: {
        shifts: {
          include: { assignments: { select: { personId: true } } },
          orderBy: { startTime: 'asc' },
        },
      },
    });

    if (!roster) {
      throw new NotFoundException('Roster not found.');
    }

    this.assertCanReadRoster(
      user,
      actor.organizationUnitId,
      roster.organizationUnitId,
      roster.status,
    );
    const result = await this.queryHelper.buildPlanVsActualForRoster(roster);

    return {
      rosterId: roster.id,
      periodStart: roster.periodStart.toISOString(),
      periodEnd: roster.periodEnd.toISOString(),
      ...result,
    };
  }

  async createRosterShift(user: AuthenticatedIdentity, rosterId: string, payload: unknown) {
    return this.shiftHelper.createRosterShift(user, rosterId, payload);
  }

  async updateRosterShift(
    user: AuthenticatedIdentity,
    rosterId: string,
    shiftId: string,
    payload: unknown,
  ) {
    return this.shiftHelper.updateRosterShift(user, rosterId, shiftId, payload);
  }

  async deleteRosterShift(
    user: AuthenticatedIdentity,
    rosterId: string,
    shiftId: string,
    query?: unknown,
  ) {
    return this.shiftHelper.deleteRosterShift(user, rosterId, shiftId, query);
  }

  async assignRosterShift(
    user: AuthenticatedIdentity,
    rosterId: string,
    shiftId: string,
    payload: unknown,
  ) {
    return this.assignmentHelper.assignRosterShift(user, rosterId, shiftId, payload);
  }

  async unassignRosterShift(
    user: AuthenticatedIdentity,
    rosterId: string,
    shiftId: string,
    assignmentId: string,
    employmentAssignmentId?: string,
    query?: unknown,
  ) {
    return this.assignmentHelper.unassignRosterShift(
      user,
      rosterId,
      shiftId,
      assignmentId,
      employmentAssignmentId,
      query,
    );
  }
}
