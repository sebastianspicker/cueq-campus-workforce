/** Adds names for the ids a project answer already carries. */
import type { Prisma } from '@cueq/database';
import { personNames } from '../people/public.js';

export async function withProjectNames<
  T extends { managerId: string; organizationUnitId: string; parentId: string | null },
>(
  client: Pick<Prisma.TransactionClient, 'person' | 'organizationUnit' | 'project'>,
  projects: T[],
) {
  const parentIds = projects.flatMap((project) => project.parentId ?? []);
  const [managers, units, parents] = await Promise.all([
    personNames(
      client,
      projects.map((project) => project.managerId),
    ),
    client.organizationUnit.findMany({
      where: { id: { in: projects.map((project) => project.organizationUnitId) } },
      select: { id: true, name: true },
    }),
    parentIds.length
      ? client.project.findMany({
          where: { id: { in: parentIds } },
          select: { id: true, code: true, name: true },
        })
      : [],
  ]);
  return projects.map((project) => {
    const parent = parents.find((entry) => entry.id === project.parentId);
    return {
      ...project,
      managerName: managers.get(project.managerId),
      organizationUnitName: units.find((unit) => unit.id === project.organizationUnitId)?.name,
      parentName: parent ? `${parent.code} ${parent.name}` : null,
    };
  });
}
