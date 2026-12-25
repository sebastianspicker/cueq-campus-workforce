/** Names of the people and groups that tasks are assigned to. */
import type { Prisma } from '@cueq/database';
import { personNames } from '../people/public.js';

export async function responsibleNames(
  client: Pick<Prisma.TransactionClient, 'person' | 'taskGroup'>,
  people: ReadonlyArray<string | null>,
  groups: ReadonlyArray<string | null>,
): Promise<Map<string, string>> {
  const groupIds = [...new Set(groups.filter((id): id is string => id !== null))];
  const [names, found] = await Promise.all([
    personNames(client, people),
    groupIds.length
      ? client.taskGroup.findMany({
          where: { id: { in: groupIds } },
          select: { id: true, name: true },
        })
      : [],
  ]);
  for (const group of found) names.set(group.id, group.name);
  return names;
}

export async function withResponsibleNames<
  T extends { responsiblePersonId: string | null; responsibleGroupId: string | null },
>(client: Pick<Prisma.TransactionClient, 'person' | 'taskGroup'>, tasks: T[]) {
  const names = await responsibleNames(
    client,
    tasks.map((task) => task.responsiblePersonId),
    tasks.map((task) => task.responsibleGroupId),
  );
  return tasks.map((task) => ({
    ...task,
    responsibleName: names.get(task.responsiblePersonId ?? task.responsibleGroupId ?? ''),
  }));
}
