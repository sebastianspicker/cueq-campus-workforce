/** Validates workflow-delegation targets against live people and scope constraints. */
import { BadRequestException } from '@nestjs/common';
import { Role, type WorkflowType } from '@cueq/database';
import {
  currentPeople,
  effectiveUnitId,
  unitAppointments,
} from '../../application/authorization/effective-unit.js';
import type { PrismaService } from '../../persistence/prisma.service.js';
import { HR_LIKE_ROLES } from '../people/public.js';
import { isRoleAllowedForAllWorkflowTypes } from './workflow-routing-policy.js';
import { isRoleAllowedForType } from '../../application/authorization/request-standing.js';

type PersonStore = Pick<PrismaService, 'person'>;

async function currentDelegate(id: string, field: string, db: PersonStore) {
  const [delegate] = await currentPeople(db, { ids: [id] });
  if (!delegate) {
    throw new BadRequestException(
      `${field} person was not found or no longer works here. Choose another person.`,
    );
  }
  return delegate;
}

export async function ensureValidDelegationTarget(
  input: {
    delegatorId: string;
    delegateId: string;
    workflowType: WorkflowType | null;
    organizationUnitId?: string | null;
  },
  db: PersonStore,
) {
  if (input.delegatorId === input.delegateId) {
    throw new BadRequestException('Delegator and delegate must be different people.');
  }

  // The delegator may have left: passing on their requests is how those get decided.
  const delegator = await db.person.findUnique({
    where: { id: input.delegatorId },
    select: { organizationUnitId: true, employmentAssignments: unitAppointments() },
  });
  if (!delegator) {
    throw new BadRequestException('delegatorId person was not found.');
  }
  const delegate = await currentDelegate(input.delegateId, 'delegateId', db);

  const delegateRoleAllowed = input.workflowType
    ? isRoleAllowedForType(delegate.role, input.workflowType)
    : isRoleAllowedForAllWorkflowTypes(delegate.role);
  if (!delegateRoleAllowed) {
    if (input.workflowType) {
      throw new BadRequestException(
        `delegateId role cannot approve workflow type ${input.workflowType}.`,
      );
    }

    throw new BadRequestException(
      'delegateId role cannot be used for delegations without a specific workflowType.',
    );
  }

  const delegatedOrganizationUnitId = input.organizationUnitId ?? effectiveUnitId(delegator);
  if (
    (!delegatedOrganizationUnitId || delegate.organizationUnitId !== delegatedOrganizationUnitId) &&
    !HR_LIKE_ROLES.has(delegate.role)
  ) {
    throw new BadRequestException(
      'Non-HR/Admin delegates must belong to the delegated organization unit.',
    );
  }
}

/** Everyone ensureValidDelegationTarget would accept as this delegator's substitute. */
export async function delegationCandidates(
  input: { delegatorId: string; workflowType: WorkflowType | null },
  db: PersonStore,
) {
  const delegator = await db.person.findUnique({
    where: { id: input.delegatorId },
    select: { organizationUnitId: true, employmentAssignments: unitAppointments() },
  });
  if (!delegator) {
    throw new BadRequestException('delegatorId person was not found.');
  }
  const roles = (Object.values(Role) as Role[]).filter((role) =>
    input.workflowType
      ? isRoleAllowedForType(role, input.workflowType)
      : isRoleAllowedForAllWorkflowTypes(role),
  );
  const excludeId = input.delegatorId;
  const anywhere = roles.filter((role) => HR_LIKE_ROLES.has(role));
  const inUnit = roles.filter((role) => !HR_LIKE_ROLES.has(role));
  const found = [
    ...(await currentPeople(db, { roles: anywhere, excludeId })),
    ...(await currentPeople(db, {
      roles: inUnit,
      excludeId,
      organizationUnitId: effectiveUnitId(delegator),
    })),
  ];
  const people = await db.person.findMany({
    where: { id: { in: found.map((person) => person.id) } },
    orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }, { id: 'asc' }],
    select: { id: true, firstName: true, lastName: true },
  });
  return people.map((person) => ({
    id: person.id,
    name: `${person.firstName} ${person.lastName}`,
  }));
}

export async function validateInlineDelegation(
  input: {
    delegateToId: string;
    actorId: string;
    actorRole: string;
    actorOrganizationUnitId: string;
    requesterId: string;
    affectedPersonIds?: string[];
    workflowType: WorkflowType;
  },
  db: PersonStore,
) {
  if (input.delegateToId === input.actorId) {
    throw new BadRequestException('Approver cannot delegate to self.');
  }
  if (input.delegateToId === input.requesterId) {
    throw new BadRequestException('Requester cannot be delegated as approver.');
  }
  if (input.affectedPersonIds?.includes(input.delegateToId)) {
    throw new BadRequestException('The person the request is about cannot decide it.');
  }

  const delegate = await currentDelegate(input.delegateToId, 'delegateToId', db);
  if (!isRoleAllowedForType(delegate.role, input.workflowType)) {
    throw new BadRequestException(
      `delegateToId role cannot approve workflow type ${input.workflowType}.`,
    );
  }
  if (
    (input.actorRole === Role.TEAM_LEAD || input.actorRole === Role.SHIFT_PLANNER) &&
    (!input.actorOrganizationUnitId ||
      delegate.organizationUnitId !== input.actorOrganizationUnitId) &&
    !HR_LIKE_ROLES.has(delegate.role)
  ) {
    throw new BadRequestException(
      'Team leads and shift planners can only delegate within their own organization unit or to HR/Admin.',
    );
  }
}
