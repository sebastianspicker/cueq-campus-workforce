/** New work may only be recorded under a time type that is switched on. */
import { BadRequestException } from '@nestjs/common';
import type { Prisma } from '@cueq/database';

export async function requireActiveTimeType(
  tx: Pick<Prisma.TransactionClient, 'timeType'>,
  id: string,
) {
  const timeType = await tx.timeType.findUnique({
    where: { id },
    select: { code: true, category: true, isActive: true },
  });
  if (!timeType?.isActive) {
    throw new BadRequestException({
      code: 'TIME_TYPE_INACTIVE',
      message: 'This time type is switched off or does not exist. Choose another time type.',
    });
  }
  return { code: timeType.code, category: timeType.category };
}
