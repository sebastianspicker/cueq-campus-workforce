/** Who a template task belongs to, and whether these people and groups exist. */
import { ConflictException } from '@nestjs/common';
import type { Prisma } from '@cueq/database';
import type { LifecycleDefinition } from './lifecycle-definition.js';

type LifecycleTaskDefinition = LifecycleDefinition['tasks'][number];

export function taskResponsibility(task: LifecycleTaskDefinition, subjectPersonId: string) {
  if (task.responsibleKind === 'SUBJECT') {
    return { responsiblePersonId: subjectPersonId, responsibleGroupId: null };
  }
  if (task.responsibleKind === 'PERSON') {
    return { responsiblePersonId: task.responsibleId, responsibleGroupId: null };
  }
  return { responsiblePersonId: null, responsibleGroupId: task.responsibleId };
}

/** The subject of an instance is known to exist, so only named people and groups are looked up. */
export async function assertResponsibleTargetsExist(
  tx: Prisma.TransactionClient,
  tasks: LifecycleTaskDefinition[],
) {
  const targets = (kind: LifecycleTaskDefinition['responsibleKind']) => [
    ...new Set(
      tasks.flatMap((task) =>
        task.responsibleKind === kind && task.responsibleId ? [task.responsibleId] : [],
      ),
    ),
  ];
  const personIds = targets('PERSON');
  const groupIds = targets('GROUP');
  const [people, groups] = await Promise.all([
    tx.person.findMany({ where: { id: { in: personIds } }, select: { id: true } }),
    tx.taskGroup.findMany({ where: { id: { in: groupIds } }, select: { id: true } }),
  ]);
  const found = new Set([...people, ...groups].map((row) => row.id));
  const missing = new Set([...personIds, ...groupIds].filter((id) => !found.has(id)));
  if (!missing.size) return;
  const keys = tasks.flatMap((task) =>
    task.responsibleId && missing.has(task.responsibleId) ? [task.key] : [],
  );
  throw new ConflictException({
    code: 'LIFECYCLE_RESPONSIBLE_MISSING',
    message: `The responsible person or group of these tasks does not exist: ${keys.join(', ')}. Choose another one in the template.`,
  });
}
