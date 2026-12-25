/** Which registered HR source owns a personnel field that no person has a row for yet. */
import type { Prisma } from '@cueq/database';

export async function registeredOwnerId(
  tx: Pick<Prisma.TransactionClient, 'hrSourceSystem'>,
  fieldKey: string,
): Promise<string | null> {
  const source = await tx.hrSourceSystem.findFirst({
    where: { ownershipProfile: { path: [fieldKey], equals: 'SOURCE' } },
    // Registration refuses a second claim; older data may still hold one.
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true },
  });
  return source?.id ?? null;
}
