import type { CSSProperties } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { formatDayRange, formatWeekday } from '../../../shared/time/format';
import type { MonthRow } from './month-rows';

type TranslationFn = ReturnType<typeof useTranslations>;

/**
 * One line per person. The words beside each name say everything; the bars repeat it for the eye
 * and are left out on narrow screens.
 */
export function MonthBoard({
  t,
  month,
  rows,
  today,
}: {
  t: TranslationFn;
  /** YYYY-MM */
  month: string;
  rows: MonthRow[];
  today: string;
}) {
  const locale = useLocale();
  const tKind = useTranslations('app.status');
  const [year, monthNumber] = month.split('-').map(Number) as [number, number];
  const count = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const days = Array.from({ length: count }, (_, index) => {
    const date = `${month}-${String(index + 1).padStart(2, '0')}`;
    const weekday = new Date(date).getUTCDay();
    return { date, number: index + 1, weekend: weekday === 0 || weekday === 6 };
  });
  return (
    <div className="cq-month" style={{ '--cq-days': count } as CSSProperties}>
      <div className="cq-month-days" aria-hidden="true">
        {days.map((day) => (
          <span key={day.date} data-weekend={day.weekend || undefined}>
            <small>{formatWeekday(day.date, locale, true)}</small>
            <b data-today={day.date === today || undefined}>{day.number}</b>
          </span>
        ))}
      </div>
      <ul className="cq-month-rows">
        {rows.map((row) => (
          <li key={row.personId}>
            <div className="cq-month-person">
              <strong>{row.name}</strong>
              <ul>
                {row.entries.map(({ entry }) => (
                  <li key={`${entry.id}:${entry.startDate}`}>
                    {t(entry.status === 'REQUESTED' ? 'entryRequested' : 'entry', {
                      kind: entry.type ? tKind(entry.type) : t('away'),
                      range: formatDayRange(entry.startDate, entry.endDate, locale),
                    })}
                    {entry.note ? <small>{entry.note}</small> : null}
                  </li>
                ))}
              </ul>
            </div>
            <div className="cq-month-lane" aria-hidden="true">
              {days
                .filter((day) => day.weekend || day.date === today)
                .map((day) => (
                  <i
                    key={day.date}
                    data-today={day.date === today || undefined}
                    style={{ gridColumn: day.number }}
                  />
                ))}
              {row.entries.map(({ entry, fromDay, toDay }) => (
                <b
                  key={`${entry.id}:${entry.startDate}`}
                  data-state={entry.status === 'REQUESTED' ? 'requested' : 'granted'}
                  style={{ gridColumn: `${fromDay} / ${toDay + 1}` }}
                />
              ))}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
