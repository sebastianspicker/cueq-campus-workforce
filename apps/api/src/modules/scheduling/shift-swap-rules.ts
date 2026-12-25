/** When a rostered shift may still change hands. */
import { ConflictException } from '@nestjs/common';
import type { Prisma } from '@cueq/database';

/** A shift that has begun or been worked belongs to the person who had it. */
export async function assertShiftSwappable(
  db: Pick<Prisma.TransactionClient, 'booking'>,
  shift: { id: string; startTime: Date },
  fromPersonId: string,
) {
  if (shift.startTime.getTime() <= Date.now()) {
    throw new ConflictException({
      code: 'SHIFT_ALREADY_STARTED',
      message: 'This shift has already started and can no longer be swapped.',
    });
  }
  const worked = await db.booking.findFirst({
    where: { shiftId: shift.id, personId: fromPersonId },
    select: { id: true },
  });
  if (worked) {
    throw new ConflictException({
      code: 'SHIFT_SWAP_ALREADY_WORKED',
      message: 'Time is already booked on this shift, so it can no longer be swapped.',
    });
  }
}

type ShiftAsAgreed = { startTime: Date; endTime: Date; updatedAt: Date };

/** Whether the colleague has agreed to the shift as it is now; without a shift, at all. */
export function hasSwapConsent(requestPayload: unknown, shift: ShiftAsAgreed | null): boolean {
  const field = (name: string): unknown => Reflect.get(Object(requestPayload), name);
  const consentedAt = field('targetConsentAt');
  if (typeof consentedAt !== 'string') return false;
  if (!shift) return true;
  const start = field('consentShiftStart');
  const end = field('consentShiftEnd');
  // Older consents carry no times: they hold only while nothing has changed the shift since.
  if (typeof start !== 'string' || typeof end !== 'string') {
    return shift.updatedAt.getTime() <= Date.parse(consentedAt);
  }
  return (
    Date.parse(start) === shift.startTime.getTime() && Date.parse(end) === shift.endTime.getTime()
  );
}

/** Nobody is given a shift without having agreed to it. */
export function assertSwapConsentGiven(requestPayload: unknown, shift: ShiftAsAgreed) {
  if (!hasSwapConsent(requestPayload, shift)) {
    throw new ConflictException({
      code: 'SHIFT_SWAP_CONSENT_MISSING',
      message:
        'The colleague who would take this shift has not accepted it as it is now. Ask them to answer the request first.',
    });
  }
}
