/** Display names for ids an answer already returns; never a way to look people up. */
import type { Prisma } from '@cueq/database';

export async function personNames(
  client: Pick<Prisma.TransactionClient, 'person'>,
  ids: ReadonlyArray<string | null | undefined>,
): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  if (!wanted.length) return new Map();
  const people = await client.person.findMany({
    where: { id: { in: wanted } },
    select: { id: true, firstName: true, lastName: true },
  });
  return new Map(people.map((p) => [p.id, `${p.firstName} ${p.lastName}`]));
}
