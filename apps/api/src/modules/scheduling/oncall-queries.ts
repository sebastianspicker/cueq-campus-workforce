import { cursorPage, cursorWhere } from '../../persistence/queries/cursor-page.js';
import { ForbiddenException } from '@nestjs/common';
import { Role, type Prisma } from '@cueq/database';
import { evaluateOnCallRestCompliance } from '@cueq/domain';
import { getWorkingTimeRules } from '@cueq/policy';
import { berlinDate } from '../attendance/public.js';
import { ListOnCallDeploymentsQuerySchema, ListOnCallRotationsQuerySchema } from '@cueq/contracts';
import { shiftsOfPeople } from '../../application/roster/person-shifts.js';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import type { PrismaService } from '../../persistence/prisma.service.js';
import { parseRequest } from '../../platform/http/validation/zod-validation.pipe.js';
import { APPROVAL_ROLES, assertCanActForPerson, type AssignmentHelper } from '../people/public.js';
import { onCallDateWindowWhere } from './oncall-date-window.js';
import { bookedWork, REST_LOOKBACK_MS, restInput } from './call-out-rest.js';

type OnCallActor = { id: string; organizationUnitId: string };

export async function listOnCallRotations(
  prisma: PrismaService,
  assignmentHelper: AssignmentHelper,
  user: AuthenticatedIdentity,
  actor: OnCallActor,
  query: unknown,
) {
  if (!APPROVAL_ROLES.has(user.role) && user.role !== Role.EMPLOYEE) {
    throw new ForbiddenException('Role does not permit reading rotations.');
  }

  const parsed = parseRequest(ListOnCallRotationsQuerySchema, query);
  const scopedPersonId = user.role === Role.EMPLOYEE ? actor.id : parsed.personId;
  const assignmentId = scopedPersonId
    ? (
        await assignmentHelper.selectAssignment(
          scopedPersonId,
          parsed.assignmentId,
          undefined,
          parsed.from ? new Date(parsed.from) : undefined,
        )
      ).id
    : parsed.assignmentId;
  const where: Prisma.OnCallRotationWhereInput = {
    personId: parsed.personId,
    assignmentId,
    organizationUnitId: parsed.organizationUnitId,
    ...onCallDateWindowWhere(parsed),
  };
  if (user.role === Role.EMPLOYEE) where.personId = actor.id;
  else if (user.role === Role.TEAM_LEAD || user.role === Role.SHIFT_PLANNER) {
    where.organizationUnitId = actor.organizationUnitId;
  }
  const rows = await prisma.onCallRotation.findMany({
    where: { AND: [where, cursorWhere('startTime', parsed.cursor, parsed.order)] },
    orderBy: [{ startTime: parsed.order }, { id: parsed.order }],
    take: parsed.limit + 1,
    include: {
      person: { select: { firstName: true, lastName: true } },
      organizationUnit: { select: { name: true } },
    },
  });
  return cursorPage(
    rows,
    parsed.limit,
    'startTime',
    (row) => row.startTime,
    (row) => ({
      id: row.id,
      personId: row.personId,
      assignmentId: row.assignmentId,
      organizationUnitId: row.organizationUnitId,
      startTime: row.startTime.toISOString(),
      endTime: row.endTime.toISOString(),
      rotationType: row.rotationType,
      note: row.note,
      firstName: row.person.firstName,
      lastName: row.person.lastName,
      organizationUnitName: row.organizationUnit.name,
    }),
  );
}

export async function listOnCallDeployments(
  prisma: PrismaService,
  assignmentHelper: AssignmentHelper,
  user: AuthenticatedIdentity,
  actor: OnCallActor,
  query: unknown,
) {
  if (!APPROVAL_ROLES.has(user.role) && user.role !== Role.EMPLOYEE) {
    throw new ForbiddenException('Role does not permit reading deployments.');
  }

  const parsed = parseRequest(ListOnCallDeploymentsQuerySchema, query);
  const scopedPersonId = user.role === Role.EMPLOYEE ? actor.id : parsed.personId;
  const assignmentId = scopedPersonId
    ? (
        await assignmentHelper.selectAssignment(
          scopedPersonId,
          parsed.assignmentId,
          undefined,
          parsed.from ? new Date(parsed.from) : undefined,
        )
      ).id
    : parsed.assignmentId;
  const where: Prisma.OnCallDeploymentWhereInput = {
    personId: parsed.personId,
    assignmentId,
    rotation: parsed.organizationUnitId
      ? { organizationUnitId: parsed.organizationUnitId }
      : undefined,
    ...onCallDateWindowWhere(parsed),
  };
  if (user.role === Role.EMPLOYEE) where.personId = actor.id;
  else if (user.role === Role.TEAM_LEAD || user.role === Role.SHIFT_PLANNER) {
    where.rotation = { organizationUnitId: actor.organizationUnitId };
  }

  const deployments = await prisma.onCallDeployment.findMany({
    where: { AND: [where, cursorWhere('startTime', parsed.cursor, parsed.order)] },
    orderBy: [{ startTime: parsed.order }, { id: parsed.order }],
    take: parsed.limit + 1,
    include: {
      person: { select: { firstName: true, lastName: true } },
      rotation: { select: { organizationUnit: { select: { name: true } } } },
    },
  });
  return cursorPage(
    deployments,
    parsed.limit,
    'startTime',
    (row) => row.startTime,
    (deployment) => ({
      id: deployment.id,
      personId: deployment.personId,
      assignmentId: deployment.assignmentId,
      rotationId: deployment.rotationId,
      startTime: deployment.startTime.toISOString(),
      endTime: deployment.endTime.toISOString(),
      remote: deployment.remote,
      ticketReference: deployment.ticketReference,
      eventReference: deployment.eventReference,
      description: deployment.description,
      firstName: deployment.person.firstName,
      lastName: deployment.person.lastName,
      organizationUnitName: deployment.rotation.organizationUnit.name,
    }),
  );
}

export async function onCallCompliance(
  prisma: PrismaService,
  assignmentHelper: AssignmentHelper,
  user: AuthenticatedIdentity,
  actor: OnCallActor,
  personId: string | undefined,
  nextShiftStart: string,
  assignmentId?: string,
) {
  const targetPersonId = personId ?? actor.id;
  assertCanActForPerson(user, actor.id, targetPersonId);
  const shiftStart = new Date(nextShiftStart);
  const assignment = await assignmentHelper.selectAssignment(
    targetPersonId,
    assignmentId,
    undefined,
    shiftStart,
  );
  const activeRotation = await prisma.onCallRotation.findFirst({
    where: {
      personId: targetPersonId,
      assignmentId: assignment.id,
      startTime: { lte: shiftStart },
      endTime: { gte: shiftStart },
    },
    orderBy: { startTime: 'desc' },
  });
  const rest = await restBeforeShift(prisma, targetPersonId, shiftStart);
  const result = evaluateOnCallRestCompliance(rest, {
    restRule: getWorkingTimeRules(berlinDate(shiftStart)).restRule,
  });

  return { personId: targetPersonId, rotationId: activeRotation?.id ?? null, ...result };
}

/** The call-outs before a shift and the work before them, as the roster judges them. */
async function restBeforeShift(prisma: PrismaService, personId: string, shiftStart: Date) {
  const from = new Date(shiftStart.getTime() - REST_LOOKBACK_MS);
  const before = { startTime: { lt: shiftStart }, endTime: { gt: from } };
  const [deployments, bookings, assigned] = await Promise.all([
    prisma.onCallDeployment.findMany({
      where: { personId, ...before },
      select: { startTime: true, endTime: true },
    }),
    bookedWork(prisma, { personIds: [personId], from, to: shiftStart }),
    shiftsOfPeople(prisma, {
      personIds: [personId],
      from,
      // Includes a shift planned for exactly this time, whose end is then known.
      to: new Date(shiftStart.getTime() + 1),
      publishedOnly: true,
    }),
  ]);
  const shifts = assigned.map(({ shift }) => shift);
  const isAsked = ({ startTime }: { startTime: Date }) =>
    startTime.getTime() === shiftStart.getTime();
  return restInput(
    { startTime: shiftStart, endTime: shifts.find(isAsked)?.endTime },
    { deployments, bookings, shifts: shifts.filter((shift) => !isAsked(shift)) },
  );
}
