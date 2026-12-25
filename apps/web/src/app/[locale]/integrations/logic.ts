/** "vor 3 Minuten" for the last contact of a terminal; null when it never made one. */
export function lastContact(seen: string | null, locale: string, now = Date.now()): string | null {
  if (!seen) return null;
  const format = new Intl.RelativeTimeFormat(locale === 'en' ? 'en-GB' : 'de-DE', {
    numeric: 'auto',
  });
  const minutes = Math.floor((now - Date.parse(seen)) / 60_000);
  if (minutes < 1) return format.format(0, 'second');
  if (minutes < 60) return format.format(-minutes, 'minute');
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? format.format(-hours, 'hour') : format.format(-Math.floor(hours / 24), 'day');
}

/** Message keys cannot contain dots. */
export const eventKey = (type: string) => `events.${type.replace('.', '_')}`;
