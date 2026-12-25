/** One person's bookings and absences in a closing month, for HR to choose what to correct. */
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@cueq/database';
import { PrismaService } from '../../persistence/prisma.service.js';
import { boundaryInstant } from '../../application/time/month-boundaries.js';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import { AuditHelper } from '../audit/public.js';
import { inclusivePeriodEndToExclusive } from '../attendance/public.js';
import { PersonHelper, recordPersonnelReads } from '../people/public.js';

const assignment = { select: { label: true } } as const;

/** Appointments with terms in the month, in the unit if there is one; terms may have no start. */
function appointmentsIn(organizationUnitId: string | null, from: Date, to: Date) {
  return {
    terms: {
      some: {
        ...(organizationUnitId && { organizationUnitId }),
        AND: [
          { OR: [{ effectiveFrom: null }, { effectiveFrom: { lt: to } }] },
          { OR: [{ effectiveTo: null }, { effectiveTo: { gt: from } }] },
        ],
      },
    },
  } satisfies Prisma.EmploymentAssignmentWhereInput;
}

@Injectable()
export class ClosingPersonRecordsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PersonHelper) private readonly personHelper: PersonHelper,
    @Inject(AuditHelper) private readonly auditHelper: AuditHelper,
  ) {}

  /** Everybody the closing covers, by name, so that HR finds them without the staff directory. */
  async people(closingPeriodId: string) {
    const { from, to, organizationUnitId } = await this.month(closingPeriodId);
    const items = await this.prisma.person.findMany({
      where: { employmentAssignments: { some: appointmentsIn(organizationUnitId, from, to) } },
      select: { id: true, firstName: true, lastName: true },
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }, { id: 'asc' }],
    });
    return { items };
  }

  private async month(closingPeriodId: string) {
    const period = await this.prisma.closingPeriod.findUnique({ where: { id: closingPeriodId } });
    if (!period) throw new NotFoundException('Closing period not found.');
    return {
      from: period.periodStart,
      to: inclusivePeriodEndToExclusive(period.periodEnd),
      organizationUnitId: period.organizationUnitId,
    };
  }

  async list(user: AuthenticatedIdentity, closingPeriodId: string, personId: string) {
    const actor = await this.personHelper.personForUser(user);
    const { from, to, organizationUnitId } = await this.month(closingPeriodId);
    // A unit's month shows only what its closing can correct.
    const appointment = appointmentsIn(organizationUnitId, from, to);
    const ofPerson = {
      personId,
      ...(organizationUnitId && { assignment: appointment }),
    } satisfies Prisma.BookingWhereInput & Prisma.AbsenceWhereInput;

    // Work counts from Berlin midnight, as the correction checks it; absences are calendar days.
    const work = { from: boundaryInstant(from), to: boundaryInstant(to) };

    const [assignments, bookings, absences] = await Promise.all([
      this.prisma.employmentAssignment.findMany({
        where: { personId, ...appointment },
        select: { id: true, label: true },
        orderBy: [{ label: 'asc' }, { id: 'asc' }],
      }),
      this.prisma.booking.findMany({
        where: {
          ...ofPerson,
          startTime: { lt: work.to },
          OR: [{ endTime: { gt: work.from } }, { endTime: null, startTime: { gte: work.from } }],
        },
        select: {
          id: true,
          assignmentId: true,
          startTime: true,
          endTime: true,
          timeTypeId: true,
          timeType: { select: { name: true, nameEn: true } },
          assignment,
        },
        orderBy: [{ startTime: 'asc' }, { id: 'asc' }],
      }),
      this.prisma.absence.findMany({
        where: { ...ofPerson, startDate: { lt: to }, endDate: { gte: from } },
        select: {
          id: true,
          assignmentId: true,
          type: true,
          status: true,
          startDate: true,
          endDate: true,
          assignment,
        },
        orderBy: [{ startDate: 'asc' }, { id: 'asc' }],
      }),
    ]);
    await recordPersonnelReads(this.prisma, this.auditHelper, actor.id, [personId], 'closing');

    return {
      assignments,
      bookings: bookings.map(({ assignment: appointment, timeType, ...booking }) => ({
        ...booking,
        startTime: booking.startTime.toISOString(),
        endTime: booking.endTime?.toISOString() ?? null,
        timeTypeName: timeType.name,
        timeTypeNameEn: timeType.nameEn,
        assignmentLabel: appointment.label,
      })),
      absences: absences.map(({ assignment: appointment, ...absence }) => ({
        ...absence,
        startDate: absence.startDate.toISOString().slice(0, 10),
        endDate: absence.endDate.toISOString().slice(0, 10),
        assignmentLabel: appointment.label,
      })),
    };
  }
}
