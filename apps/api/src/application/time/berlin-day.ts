/** Calendar dates and midnights in Europe/Berlin, correct across clock changes. */
const dayFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Berlin',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const hourFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Berlin',
  hour: '2-digit',
  hourCycle: 'h23',
});

function midnight(year: number, month: number, day: number) {
  // At UTC midnight Berlin is always 01:00 or 02:00; probing noon on the
  // preceding date avoids selecting the post-transition offset on DST Sundays.
  const anchor = new Date(Date.UTC(year, month - 1, day));
  const before = new Date(anchor.getTime() - 6 * 3600_000);
  const offset = (Number(hourFormatter.format(before)) - before.getUTCHours() + 24) % 24;
  return new Date(anchor.getTime() - offset * 3600_000);
}

/** The Berlin calendar date (YYYY-MM-DD) of an instant. */
export function berlinDate(instant: Date): string {
  return dayFormatter.format(instant);
}

/** The instant a Berlin calendar date begins. */
export function berlinMidnight(date: string): Date {
  const [year = NaN, month = NaN, day = NaN] = date.split('-').map(Number);
  return midnight(year, month, day);
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00.000Z`) + days * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

/** 1 = Monday to 7 = Sunday. */
export function isoWeekday(date: string): number {
  return new Date(`${date}T00:00:00.000Z`).getUTCDay() || 7;
}

/** Monday and ISO 8601 number of the week that contains the date. */
export function isoWeek(date: string): { monday: string; weekNumber: number } {
  const monday = addDays(date, 1 - isoWeekday(date));
  // The week belongs to the year of its Thursday; 4 January is always in week 1.
  const thursday = addDays(monday, 3);
  const fourthOfJanuary = `${thursday.slice(0, 4)}-01-04`;
  const firstMonday = addDays(fourthOfJanuary, 1 - isoWeekday(fourthOfJanuary));
  return {
    monday,
    weekNumber: Math.round((Date.parse(monday) - Date.parse(firstMonday)) / 604_800_000) + 1,
  };
}

export function berlinDayBounds(now: Date) {
  const date = berlinDate(now);
  return { dayStart: berlinMidnight(date), dayEnd: berlinMidnight(addDays(date, 1)) };
}
