import { berlinInstant } from '../../../shared/time/calendar-defaults';
import { isoInstantToLocalDateTimeInput } from '../../../shared/time/datetime-local';

/** The Berlin day a stored instant falls on, for a date input. */
export function inputDay(instant: string | null): string {
  return instant ? isoInstantToLocalDateTimeInput(instant).slice(0, 10) : '';
}

/** "Valid until" and "keep until" include their day; an untouched day keeps the stored instant. */
export function dayEnd(day: string, stored: string | null = null): string | null {
  if (!day) return null;
  return day === inputDay(stored) ? stored : berlinInstant(day, '23:59');
}

/** "1,4 MB" or "312 kB". */
export function fileSize(bytes: number, locale: string): string {
  const [value, unit] =
    bytes >= 1024 * 1024 ? [bytes / (1024 * 1024), 'megabyte'] : [bytes / 1024, 'kilobyte'];
  return new Intl.NumberFormat(locale === 'en' ? 'en-GB' : 'de-DE', {
    style: 'unit',
    unit,
    maximumFractionDigits: unit === 'megabyte' ? 1 : 0,
  }).format(value);
}

/** A file name people recognise, without characters file systems refuse. */
export function downloadName(title: string, version: number, mimeType: string): string {
  const extension =
    mimeType === 'application/pdf' ? 'pdf' : mimeType === 'image/png' ? 'png' : 'jpg';
  const name = title.replace(/[\\/:*?"<>|\p{Cc}]+/gu, ' ').trim() || 'document';
  return `${name} v${version}.${extension}`;
}
