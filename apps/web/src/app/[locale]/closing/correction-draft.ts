/** What a correction of a closed month is made of. */
import { ClosingBookingCorrectionSchema, type ClosingPersonRecords } from '@cueq/contracts';
import {
  isoInstantToLocalDateTimeInput,
  localDateTimeInputToIsoInstant,
} from '../../../shared/time/datetime-local';
import { formatSpan } from '../../../shared/time/format';

export type BookingRecord = ClosingPersonRecords['bookings'][number];
export type AbsenceRecord = ClosingPersonRecords['absences'][number];

/** What every correction is sent with. */
export interface CorrectionTarget {
  periodId: string;
  workflowId: string;
  personId: string;
  personName: string;
  /** The person's appointments the closing covers. */
  assignments: Array<{ id: string; label: string }>;
}

/** People whose name holds every word that was typed. */
export function matching<T extends { firstName: string; lastName: string }>(
  people: T[],
  query: string,
): T[] {
  const words = query
    .toLocaleLowerCase('de')
    .split(/[\s,]+/u)
    .filter(Boolean);
  if (!words.length) return [];
  return people.filter((person) => {
    const name = `${person.firstName} ${person.lastName}`.toLocaleLowerCase('de');
    return words.every((word) => name.includes(word));
  });
}

export function bookingSpan(
  booking: Pick<BookingRecord, 'startTime' | 'endTime'>,
  locale: string,
  openEnd: string,
): string {
  const span = formatSpan(booking.startTime, booking.endTime, locale);
  return booking.endTime ? span : `${span}, ${openEnd}`;
}

/** Null when a time does not exist or the end is not after the start; nothing is sent then. */
export function bookingCorrection(
  target: Pick<CorrectionTarget, 'workflowId' | 'personId'>,
  draft: { start: string; end: string; timeTypeId: string; assignmentId: string; reason: string },
  bookingId?: string,
  stored?: Pick<BookingRecord, 'startTime' | 'endTime'>,
) {
  // The input cuts seconds and reads a repeated hour as the first one, so a time nobody edited
  // is sent as it is stored.
  const instant = (input: string, original: string | null | undefined) =>
    original && input === isoInstantToLocalDateTimeInput(original)
      ? original
      : (localDateTimeInputToIsoInstant(input) ?? undefined);
  const parsed = ClosingBookingCorrectionSchema.safeParse({
    workflowId: target.workflowId,
    personId: target.personId,
    bookingId,
    assignmentId: draft.assignmentId || undefined,
    timeTypeId: draft.timeTypeId || undefined,
    startTime: instant(draft.start, stored?.startTime),
    endTime: instant(draft.end, stored?.endTime),
    reason: draft.reason.trim(),
  });
  return parsed.success ? parsed.data : null;
}
