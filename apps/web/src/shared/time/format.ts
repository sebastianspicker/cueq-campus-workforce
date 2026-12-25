/** One place for every date, time and duration people read. Instants are shown in Berlin time. */
const ZONE = 'Europe/Berlin';
const DAY_ONLY = /^\d{4}-\d{2}-\d{2}(?:T00:00:00(?:\.000)?Z)?$/u;
const formatters = new Map<string, Intl.DateTimeFormat>();

function language(locale: string): string {
  return locale === 'en' ? 'en-GB' : 'de-DE';
}

function format(value: Date, locale: string, zone: string, options: Intl.DateTimeFormatOptions) {
  const key = JSON.stringify([locale, zone, options]);
  let formatter = formatters.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(language(locale), { timeZone: zone, ...options });
    formatters.set(key, formatter);
  }
  return formatter.format(value);
}

/** Calendar days are stored at UTC midnight and must not move with the zone. */
function dayFormat(value: string, locale: string, options: Intl.DateTimeFormatOptions): string {
  return format(new Date(value), locale, DAY_ONLY.test(value) ? 'UTC' : ZONE, options);
}

export function formatDay(value: string, locale: string): string {
  return dayFormat(value, locale, { day: 'numeric', month: 'long', year: 'numeric' });
}

/** "2.3.2026" for tables, where the month in words would break the line. */
export function formatDayShort(value: string, locale: string): string {
  return dayFormat(value, locale, { day: 'numeric', month: 'numeric', year: 'numeric' });
}

export function formatDayMonth(value: string, locale: string): string {
  return dayFormat(value, locale, { day: 'numeric', month: 'long' });
}

export function formatWeekday(value: string, locale: string, short = false): string {
  return dayFormat(value, locale, { weekday: short ? 'short' : 'long' });
}

/** "9.–15. März 2026" for two calendar days, a single day when they are the same. */
export function formatDayRange(from: string, to: string, locale: string): string {
  return new Intl.DateTimeFormat(language(locale), {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).formatRange(new Date(from), new Date(to));
}

/** "März" for YYYY-MM. */
export function formatMonthName(month: string, locale: string): string {
  return format(new Date(`${month}-01T00:00:00Z`), locale, 'UTC', { month: 'long' });
}

/** "März 2026" for YYYY-MM or any day of the month. */
export function formatMonth(value: string, locale: string): string {
  return format(new Date(`${value.slice(0, 7)}-01T00:00:00Z`), locale, 'UTC', {
    month: 'long',
    year: 'numeric',
  });
}

export function formatDateTime(value: string, locale: string): string {
  return `${formatDay(value, locale)}, ${formatTime(value, locale)}`;
}

/** "9. März 2026, 08:00–16:30"; an end on another day carries that day. */
export function formatSpan(start: string, end: string | null, locale: string): string {
  const day = formatDay(start, locale);
  const from = `${day}, ${formatTime(start, locale)}`;
  if (!end) return from;
  const lastDay = formatDay(end, locale);
  return `${from}–${lastDay === day ? '' : `${lastDay}, `}${formatTime(end, locale)}`;
}

export function formatPercent(ratio: number, locale: string): string {
  return new Intl.NumberFormat(language(locale), {
    style: 'percent',
    maximumFractionDigits: 0,
  }).format(ratio);
}

/** A stored day, an instant, a yes/no value or a plain text, the way people read it. */
export function formatValue(value: unknown, locale: string): string {
  if (value === null || value === undefined || value === '') return '–';
  if (typeof value === 'number') return formatNumber(value, locale);
  if (Array.isArray(value)) return value.map((entry) => formatValue(entry, locale)).join(', ');
  const text = String(value);
  if (DAY_ONLY.test(text)) return formatDay(text, locale);
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}.*Z$/u.test(text) ? formatDateTime(text, locale) : text;
}

export function formatTime(value: string, locale: string): string {
  return format(new Date(value), locale, ZONE, { hour: '2-digit', minute: '2-digit' });
}

/** "7:58" for 7.97 hours; the sign is only shown when asked for or negative. */
export function formatHours(hours: number, signed = false): string {
  const minutes = Math.round(Math.abs(hours) * 60);
  const sign = minutes === 0 ? '' : hours < 0 ? '−' : signed ? '+' : '';
  return `${sign}${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
}

export function formatNumber(value: number, locale: string, digits = 2): string {
  return new Intl.NumberFormat(language(locale), { maximumFractionDigits: digits }).format(value);
}
