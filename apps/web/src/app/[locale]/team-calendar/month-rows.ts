import type { TeamCalendarEntry } from '@cueq/contracts';

export interface MonthRow {
  personId: string;
  name: string;
  entries: Array<{
    entry: TeamCalendarEntry;
    /** Days of the month, both included, cut to the month shown. */
    fromDay: number;
    toDay: number;
  }>;
}

const dayOfMonth = (date: string) => Number(date.slice(8, 10));

/** One row per person, by name; absences that reach beyond the month are cut at its edges. */
export function monthRows(entries: TeamCalendarEntry[], first: string, last: string): MonthRow[] {
  const rows = new Map<string, MonthRow>();
  for (const entry of entries) {
    const row = rows.get(entry.personId) ?? {
      personId: entry.personId,
      name: entry.personName,
      entries: [],
    };
    row.entries.push({
      entry,
      fromDay: entry.startDate < first ? 1 : dayOfMonth(entry.startDate),
      toDay: dayOfMonth(entry.endDate > last ? last : entry.endDate),
    });
    rows.set(entry.personId, row);
  }
  return [...rows.values()].sort((left, right) => left.name.localeCompare(right.name, 'de'));
}
