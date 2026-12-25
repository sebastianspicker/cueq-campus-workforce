/** Which approved corrections still count: each correction round needs its own. */
import type { Prisma } from '@cueq/database';
import { ConflictException } from '@nestjs/common';

export const NO_LEAD_SIGNATURE = {
  leadApprovedAt: null,
  leadApprovedById: null,
  leadApprovalOverrideReason: null,
};

/**
 * A signature covers the numbers the lead saw, so a change makes it due again.
 * Returns what the audit entry of that change has to say.
 */
export async function withdrawLeadSignature(
  tx: Pick<Prisma.TransactionClient, 'closingPeriod'>,
  period: { id: string; leadApprovedAt: Date | null },
): Promise<{ leadSignatureCleared?: true }> {
  if (!period.leadApprovedAt) return {};
  await tx.closingPeriod.update({
    where: { id: period.id },
    data: NO_LEAD_SIGNATURE,
  });
  return { leadSignatureCleared: true };
}

/** `closedAt` is the latest HR approval; a request made before it belongs to a finished round. */
export function assertCurrentCorrectionRound(
  workflow: { createdAt: Date },
  period: { closedAt: Date | null },
): void {
  if (period.closedAt && workflow.createdAt <= period.closedAt) {
    throw new ConflictException({
      code: 'CLOSING_CORRECTION_OUTDATED',
      message:
        'This correction request belongs to an earlier round. Request a new post-close correction.',
    });
  }
}
