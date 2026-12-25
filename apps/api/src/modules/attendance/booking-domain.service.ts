import { toBookingDto } from './booking-response.mapper.js';
import { cursorPage, cursorWhere } from '../../persistence/queries/cursor-page.js';
/** Owns employee booking reads and guarded booking mutations. */
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { BookingSource } from '@cueq/database';
import { CreateBookingSchema, BookingQuerySchema } from '@cueq/contracts';
import { PrismaService } from '../../persistence/prisma.service.js';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import { AssignmentHelper, PersonHelper, assertCanActForPerson } from '../people/public.js';
import { AuditHelper, EventOutboxHelper } from '../audit/public.js';
import { ClosingLockHelper } from '../../platform/transactions/closing-lock.helper.js';
import { parseRequest } from '../../platform/http/validation/zod-validation.pipe.js';
import { writeBookingCreation } from './booking-create.writer.js';
import { writeBookingEnd } from './booking-end.writer.js';

/** A slow connection or a clock that is slightly off still counts as clocking in now. */
const CLOCK_IN_TOLERANCE_MS = 15 * 60_000;

/** Nobody records their own past work alone: that goes through a request somebody else decides. */
function assertClockingIn(startTime: Date, endTime: Date | null): void {
  if (!endTime && Math.abs(Date.now() - startTime.getTime()) <= CLOCK_IN_TOLERANCE_MS) return;
  throw new ConflictException({
    code: 'BOOKING_NEEDS_REQUEST',
    message:
      'You can only start a booking for now. Ask for a missing booking with POST /v1/workflows/missing-bookings.',
  });
}

/**
 * Owns employee booking reads and writes outside controlled closing corrections or integrations.
 * Writes validate lock and overlap invariants, record audit evidence, and enqueue domain events atomically.
 */
@Injectable()
export class BookingDomainService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PersonHelper) private readonly personHelper: PersonHelper,
    @Inject(AssignmentHelper) private readonly assignmentHelper: AssignmentHelper,
    @Inject(AuditHelper) private readonly auditHelper: AuditHelper,
    @Inject(ClosingLockHelper) private readonly closingLockHelper: ClosingLockHelper,
    @Inject(EventOutboxHelper) private readonly eventOutboxHelper: EventOutboxHelper,
  ) {}

  async listMyBookings(user: AuthenticatedIdentity, query: unknown = {}): Promise<unknown> {
    const person = await this.personHelper.personForUser(user);

    const parsed = parseRequest(BookingQuerySchema, query);
    const assignment = await this.assignmentHelper.selectAssignment(
      person.id,
      parsed.assignmentId,
      undefined,
      parsed.from ? new Date(parsed.from) : undefined,
    );
    const bookings = await this.prisma.booking.findMany({
      where: {
        personId: person.id,
        assignmentId: assignment.id,
        startTime: {
          ...(parsed.from ? { gte: new Date(parsed.from) } : {}),
          ...(parsed.to ? { lt: new Date(parsed.to) } : {}),
        },
        AND: [cursorWhere('startTime', parsed.cursor, 'desc')],
      },
      include: { timeType: true },
      orderBy: [{ startTime: 'desc' }, { id: 'desc' }],
      take: parsed.limit + 1,
    });

    return cursorPage(
      bookings,
      parsed.limit,
      'startTime',
      (row) => row.startTime,
      (booking) => toBookingDto(booking),
    );
  }

  async getBookingById(user: AuthenticatedIdentity, id: string): Promise<unknown> {
    const actor = await this.personHelper.personForUser(user);
    const booking = await this.prisma.booking.findUnique({
      where: { id },
      include: { timeType: true },
    });
    if (!booking) throw new NotFoundException('Booking not found');
    assertCanActForPerson(user, actor.id, booking.personId);
    return toBookingDto(booking);
  }

  async createBooking(user: AuthenticatedIdentity, payload: unknown): Promise<unknown> {
    const actor = await this.personHelper.personForUser(user);
    const parsed = parseRequest(CreateBookingSchema, payload);

    assertCanActForPerson(user, actor.id, parsed.personId);

    if (parsed.source === BookingSource.CORRECTION) {
      throw new BadRequestException(
        'Use POST /v1/closing-periods/{id}/corrections/bookings for controlled correction entries.',
      );
    }
    if (parsed.source === BookingSource.IMPORT || parsed.source === BookingSource.TERMINAL) {
      throw new BadRequestException(
        'Booking source IMPORT/TERMINAL is reserved for integration ingestion paths.',
      );
    }

    const startTime = new Date(parsed.startTime);
    const endTime = parsed.endTime ? new Date(parsed.endTime) : null;
    if (parsed.personId === actor.id) assertClockingIn(startTime, endTime);
    const from = startTime;
    const to = endTime ?? startTime;
    const resolved = await this.assignmentHelper.resolveInterval(
      parsed.personId,
      startTime,
      endTime ?? undefined,
      parsed.assignmentId,
      undefined,
      { termsAtStart: true },
    );

    const closingAttempt = {
      actorId: actor.id,
      organizationUnitId: resolved.organizationUnitId,
      from,
      to,
      attemptedAction: 'BOOKING_CREATE',
      entityType: 'Booking',
      entityId: `${parsed.personId}:${parsed.startTime}`,
    };
    await this.closingLockHelper.assertClosingPeriodUnlockedForRange(closingAttempt);

    const booking = await this.prisma
      .$transaction((tx) =>
        writeBookingCreation(tx, {
          actorId: actor.id,
          parsed,
          resolved,
          startTime,
          endTime,
          from,
          assignmentHelper: this.assignmentHelper,
          assertClosingUnlocked: (transaction) =>
            this.closingLockHelper.assertClosingPeriodUnlockedForRangeInTransaction(
              {
                organizationUnitId: resolved.organizationUnitId,
                from,
                to,
              },
              transaction,
            ),
          auditHelper: this.auditHelper,
          eventOutboxHelper: this.eventOutboxHelper,
        }),
      )
      .catch((error: unknown) =>
        this.closingLockHelper.rethrowWithDurableClosingAudit(error, closingAttempt),
      );

    return toBookingDto(booking);
  }

  /** Ends a running booking at the server's current time. */
  async endBooking(user: AuthenticatedIdentity, id: string): Promise<unknown> {
    const actor = await this.personHelper.personForUser(user);
    const running = await this.prisma.booking.findUnique({ where: { id } });
    if (!running) throw new NotFoundException('Booking not found');
    assertCanActForPerson(user, actor.id, running.personId);

    const endTime = new Date();
    // The start decides the terms: a night shift may run into the first day of a new contract.
    const resolved = await this.assignmentHelper.resolveInterval(
      running.personId,
      running.startTime,
      undefined,
      running.assignmentId,
      undefined,
      { termsAtStart: true },
    );
    const range = {
      organizationUnitId: resolved.organizationUnitId,
      from: running.startTime,
      to: endTime,
    };
    const closingAttempt = {
      ...range,
      actorId: actor.id,
      attemptedAction: 'BOOKING_END',
      entityType: 'Booking',
      entityId: id,
    };
    const booking = await this.prisma
      .$transaction((tx) =>
        writeBookingEnd(tx, {
          actorId: actor.id,
          bookingId: id,
          personId: running.personId,
          endTime,
          resolved,
          assignmentHelper: this.assignmentHelper,
          assertClosingUnlocked: (transaction) =>
            this.closingLockHelper.assertClosingPeriodUnlockedForRangeInTransaction(
              range,
              transaction,
            ),
          auditHelper: this.auditHelper,
          eventOutboxHelper: this.eventOutboxHelper,
        }),
      )
      .catch((error: unknown) =>
        this.closingLockHelper.rethrowWithDurableClosingAudit(error, closingAttempt),
      );
    return toBookingDto(booking);
  }
}
