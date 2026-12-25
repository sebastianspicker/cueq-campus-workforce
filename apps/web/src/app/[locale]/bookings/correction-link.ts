/** Opens the correction form with this booking already chosen. */
export function correctionPath(locale: string, bookingId: string): string {
  return `/${locale}/bookings?booking=${encodeURIComponent(bookingId)}`;
}
