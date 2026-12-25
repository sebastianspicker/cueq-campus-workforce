/** Performs guarded roster shift mutations within organization and closing constraints. */
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
} from '@nestjs/common';
import { MAX_SHIFT_DURATION_MS } from '@cueq/contracts';
import { Role } from '@cueq/database';
import {
  INBOX_NOTIFICATIONS_PORT,
  type InboxNotificationsPort,
} from '../../application/ports/inbox-notifications.port.js';
import { TimeThresholdPolicyHelper } from '../policy/public.js';
import { PrismaService } from '../../persistence/prisma.service.js';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import { AssignmentHelper, PersonHelper } from '../people/public.js';
import { AuditHelper } from '../audit/public.js';
import { ClosingLockHelper } from '../../platform/transactions/closing-lock.helper.js';
import {
  createRosterShiftMutation,
  deleteRosterShiftMutation,
  updateRosterShiftMutation,
} from './roster-shift-mutation.helper.js';

const ROSTER_WRITE_ROLES = new Set<Role>([Role.SHIFT_PLANNER, Role.HR, Role.ADMIN]);
const CROSS_UNIT_ROSTER_WRITE_ROLES = new Set<Role>([Role.HR, Role.ADMIN]);

/** Rejects a mutation when the shift scope changed after closing checks were evaluated. */
export function assertRosterClosingGuardIsCurrent(
  guarded: { organizationUnitId: string | null; from: Date; to: Date },
  current: { organizationUnitId: string | null; from: Date; to: Date },
) {
  if (
    guarded.organizationUnitId === current.organizationUnitId &&
    guarded.from.getTime() === current.from.getTime() &&
    guarded.to.getTime() === current.to.getTime()
  ) {
    return;
  }

  throw new ConflictException({
    code: 'ROSTER_SHIFT_CHANGED',
    message: 'Shift changed while the roster mutation was being prepared. Retry the request.',
    retryable: true,
  });
}

/**
 * A draft is free to change. A published roster is changed only for shifts that have not begun, and
 * only with a reason, which goes into the audit trail.
 */
export function assertRosterIsEditable(
  status: string,
  reason: string | undefined,
  ...shiftStarts: Date[]
) {
  if (status === 'DRAFT') return;
  if (status !== 'PUBLISHED') {
    throw new BadRequestException('A closed roster can no longer be changed.');
  }
  if (!reason) {
    throw new BadRequestException({
      code: 'ROSTER_CHANGE_REASON_REQUIRED',
      message: 'The roster is published. Give a reason of at least 10 characters for the change.',
    });
  }
  if (shiftStarts.some((start) => start.getTime() <= Date.now())) {
    throw new ConflictException({
      code: 'SHIFT_ALREADY_STARTED',
      message:
        'This shift has already started. Only future shifts of a published roster can change.',
    });
  }
}

/**
 * Performs lock-aware roster shift mutations while preserving organization and closing invariants.
 */
@Injectable()
export class RosterShiftHelper {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PersonHelper) private readonly personHelper: PersonHelper,
    @Inject(AssignmentHelper) private readonly assignmentHelper: AssignmentHelper,
    @Inject(AuditHelper) private readonly auditHelper: AuditHelper,
    @Inject(ClosingLockHelper) private readonly closingLockHelper: ClosingLockHelper,
    @Inject(TimeThresholdPolicyHelper) private readonly thresholds: TimeThresholdPolicyHelper,
    @Inject(INBOX_NOTIFICATIONS_PORT) private readonly notifications: InboxNotificationsPort,
  ) {}

  assertCanWriteRoster(user: AuthenticatedIdentity, actorOuId: string, rosterOuId: string) {
    if (!ROSTER_WRITE_ROLES.has(user.role)) {
      throw new ForbiddenException('Only shift planners, HR, or admins can modify rosters.');
    }
    if (!CROSS_UNIT_ROSTER_WRITE_ROLES.has(user.role) && actorOuId !== rosterOuId) {
      throw new ForbiddenException('Shift planners can only modify rosters in their own unit.');
    }
  }

  assertRosterIsDraft(status: string) {
    if (status !== 'DRAFT') {
      throw new BadRequestException('Roster is not editable unless status is DRAFT.');
    }
  }

  private assertShiftInsideRoster(
    roster: { periodStart: Date; periodEnd: Date },
    start: Date,
    end: Date,
  ) {
    if (start >= end) {
      throw new BadRequestException('Shift startTime must be before endTime.');
    }
    // The last night of a period ends in the next one and still belongs here.
    if (start < roster.periodStart || start >= roster.periodEnd) {
      throw new BadRequestException('A shift must start inside the roster period.');
    }
    if (end.getTime() - start.getTime() > MAX_SHIFT_DURATION_MS) {
      throw new BadRequestException({
        code: 'SHIFT_TOO_LONG',
        message: 'A shift is at most 24 hours long.',
      });
    }
  }

  async ensureNoOverlappingAssignedShift(
    personId: string,
    startTime: Date,
    endTime: Date,
    excludeShiftId?: string,
    db: Pick<PrismaService, 'shiftAssignment'> = this.prisma,
  ) {
    const conflicting = await db.shiftAssignment.findFirst({
      where: {
        personId,
        shift: {
          id: excludeShiftId ? { not: excludeShiftId } : undefined,
          startTime: { lt: endTime },
          endTime: { gt: startTime },
        },
      },
      include: {
        shift: {
          select: { id: true, startTime: true, endTime: true },
        },
      },
    });

    if (!conflicting) {
      return;
    }

    throw new BadRequestException({
      message: 'Person already has an overlapping assigned shift.',
      conflict: {
        shiftId: conflicting.shift.id,
        startTime: conflicting.shift.startTime.toISOString(),
        endTime: conflicting.shift.endTime.toISOString(),
      },
    });
  }

  async createRosterShift(user: AuthenticatedIdentity, rosterId: string, payload: unknown) {
    return createRosterShiftMutation(this.mutationDependencies(), user, rosterId, payload);
  }

  async updateRosterShift(
    user: AuthenticatedIdentity,
    rosterId: string,
    shiftId: string,
    payload: unknown,
  ) {
    return updateRosterShiftMutation(this.mutationDependencies(), user, rosterId, shiftId, payload);
  }

  async deleteRosterShift(
    user: AuthenticatedIdentity,
    rosterId: string,
    shiftId: string,
    query?: unknown,
  ) {
    return deleteRosterShiftMutation(this.mutationDependencies(), user, rosterId, shiftId, query);
  }

  private mutationDependencies() {
    return {
      prisma: this.prisma,
      personForUser: (user: AuthenticatedIdentity) => this.personHelper.personForUser(user),
      appendAudit: this.auditHelper.appendAudit.bind(this.auditHelper),
      closingLockHelper: this.closingLockHelper,
      assignmentHelper: this.assignmentHelper,
      assertCanWriteRoster: this.assertCanWriteRoster.bind(this),
      thresholds: this.thresholds,
      notifications: this.notifications,
      assertShiftInsideRoster: this.assertShiftInsideRoster.bind(this),
      assertClosingGuardIsCurrent: assertRosterClosingGuardIsCurrent,
      ensureNoOverlappingAssignedShift: (
        personId: string,
        startTime: Date,
        endTime: Date,
        excludeShiftId: string | undefined,
        db: Pick<PrismaService, 'shiftAssignment'>,
      ) => this.ensureNoOverlappingAssignedShift(personId, startTime, endTime, excludeShiftId, db),
    };
  }
}
