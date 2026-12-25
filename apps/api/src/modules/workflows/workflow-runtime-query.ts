/** Lists and reads workflows as one actor may see them. */
import { cursorPage, cursorWhere, parseCursor } from '../../persistence/queries/cursor-page.js';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Role, type Prisma, type WorkflowInstance } from '@cueq/database';
import type { WorkflowInboxQuery } from '@cueq/contracts';
import {
  decidableAfterEscalation,
  isRoleAllowedForType,
  supervisedBy,
} from '../../application/authorization/request-standing.js';
import { HR_LIKE_ROLES } from '../people/public.js';
import type { WorkflowActor } from './workflow-contracts.js';
import {
  availableWorkflowActions,
  ensureMayAccessWorkflow,
  isWorkflowOverdue,
  mayTakeOver,
  mayViewWorkflowReason,
} from './workflow-action-visibility.js';
import { describeWorkflows, type WorkflowReadStore } from './workflow-read-model.js';

const OPEN = ['PENDING' as const, 'ESCALATED' as const];
/** Stands in a cursor for "no due date"; those rows come last. */
const NO_DUE_DATE = new Date('9999-12-31T00:00:00.000Z');

export type VisibleWorkflow = Awaited<ReturnType<typeof present>>[number];

async function present(
  prisma: WorkflowReadStore,
  workflows: WorkflowInstance[],
  actor: WorkflowActor,
  now: Date,
) {
  const described = await describeWorkflows(prisma, workflows);
  const escalated = workflows.filter(({ status }) => status === 'ESCALATED');
  const [supervises, stillDecidable] = await Promise.all([
    // Asked only about requests that lack nothing but the role.
    supervisedBy(
      prisma,
      actor.id,
      workflows.filter(
        ({ approverId, type }) =>
          approverId === actor.id && !isRoleAllowedForType(actor.role, type),
      ),
    ),
    escalated.length
      ? decidableAfterEscalation(prisma, actor, { id: { in: escalated.map(({ id }) => id) } })
      : new Set<string>(),
  ]);
  return described.map(({ workflow, approverRole, ...details }) => {
    const standing = {
      takeOver: mayTakeOver(workflow, actor, approverRole),
      supervises: supervises(workflow),
      stillDecides: stillDecidable.has(workflow.id),
    };
    const canSeeReason = mayViewWorkflowReason(workflow, actor, standing);
    // The raw payload is replaced by the typed facts.
    const { requestPayload: _requestPayload, ...rest } = workflow;
    return {
      ...rest,
      ...details,
      reason: canSeeReason ? workflow.reason : null,
      decisionReason: canSeeReason ? workflow.decisionReason : null,
      isOverdue: isWorkflowOverdue(workflow, now),
      availableActions: availableWorkflowActions(workflow, actor, standing),
    };
  });
}

async function scopeWhere(
  prisma: WorkflowReadStore,
  actor: WorkflowActor,
  scope: WorkflowInboxQuery['scope'],
): Promise<Prisma.WorkflowInstanceWhereInput> {
  const isHr = HR_LIKE_ROLES.has(actor.role);
  if ((scope === 'HR' || scope === 'ALL') && !isHr) {
    throw new ForbiddenException('Only HR and administrators may list these requests.');
  }
  const own = [{ requesterId: actor.id }, { subjectPersonId: actor.id }];
  // Nothing about oneself can be waiting for one's own decision.
  const decidable: Prisma.WorkflowInstanceWhereInput[] = [
    { status: { in: OPEN } },
    { requesterId: { not: actor.id } },
    { OR: [{ subjectPersonId: null }, { subjectPersonId: { not: actor.id } }] },
  ];
  switch (scope) {
    case 'ASSIGNED':
      return {
        AND: decidable,
        OR: [
          { approverId: actor.id },
          { id: { in: [...(await decidableAfterEscalation(prisma, actor))] } },
        ],
      };
    case 'HR': {
      // Includes former HR staff, so that what they still hold is not overlooked.
      const hr = await prisma.person.findMany({
        where: { role: { in: [Role.HR, Role.ADMIN] } },
        select: { id: true },
      });
      return {
        AND: decidable,
        OR: [
          { status: 'ESCALATED' },
          { approverId: null },
          { approverId: { in: hr.map((person) => person.id) } },
        ],
      };
    }
    case 'MINE':
      return { OR: own };
    default:
      return isHr ? {} : { OR: [...own, { approverId: actor.id }] };
  }
}

function dueCursorWhere(cursor?: string): Prisma.WorkflowInstanceWhereInput {
  if (!cursor) return {};
  const { at, id } = parseCursor('dueAt', cursor);
  const dueAt = new Date(at);
  if (dueAt.getTime() === NO_DUE_DATE.getTime()) return { dueAt: null, id: { gt: id } };
  return { OR: [{ dueAt: { gt: dueAt } }, { dueAt, id: { gt: id } }, { dueAt: null }] };
}

/** Open requests by urgency, everything else as history, newest first. */
export async function listWorkflowInbox(
  prisma: WorkflowReadStore,
  actor: WorkflowActor,
  query: WorkflowInboxQuery,
) {
  const now = new Date();
  const byUrgency =
    query.scope === 'ASSIGNED' ||
    query.scope === 'HR' ||
    query.status === 'PENDING' ||
    query.status === 'ESCALATED';
  const workflows = await prisma.workflowInstance.findMany({
    where: {
      AND: [
        { assignmentId: query.assignmentId, status: query.status, type: query.type },
        await scopeWhere(prisma, actor, query.scope),
        byUrgency ? dueCursorWhere(query.cursor) : cursorWhere('createdAt', query.cursor, 'desc'),
        ...(query.overdueOnly ? [{ dueAt: { lte: now }, status: { in: OPEN } }] : []),
      ],
    },
    orderBy: byUrgency
      ? [{ dueAt: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }]
      : [{ createdAt: 'desc' }, { id: 'desc' }],
    take: query.limit + 1,
  });
  const page = cursorPage(
    workflows,
    query.limit,
    byUrgency ? 'dueAt' : 'createdAt',
    (row) => (byUrgency ? (row.dueAt ?? NO_DUE_DATE) : row.createdAt),
    (workflow) => workflow,
  );
  return { ...page, items: await present(prisma, page.items, actor, now) };
}

export async function getWorkflowDetail(
  prisma: WorkflowReadStore,
  actor: WorkflowActor,
  workflowId: string,
): Promise<VisibleWorkflow> {
  const workflow = await prisma.workflowInstance.findUnique({ where: { id: workflowId } });
  if (!workflow) throw new NotFoundException('Workflow not found.');
  ensureMayAccessWorkflow(workflow, actor);
  const [visible] = await present(prisma, [workflow], actor, new Date());
  if (!visible) throw new NotFoundException('Workflow not found.');
  return visible;
}
