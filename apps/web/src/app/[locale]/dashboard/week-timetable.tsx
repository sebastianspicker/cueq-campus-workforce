import type { CSSProperties } from 'react';
import type { useTranslations } from 'next-intl';
import { formatDayMonth, formatHours, formatWeekday } from '../../../shared/time/format';
import { AbsenceNote, BlockLabel, daySum } from './week-labels';
import { axisPercent, axisTicks, hourAxis, hourOfDay, type HourAxis } from './week-layout';
import type { DayRow } from './week-view';

type TranslationFn = ReturnType<typeof useTranslations>;

function span(from: number, to: number, axis: HourAxis): CSSProperties {
  const start = axisPercent(from, axis);
  return { left: `${start}%`, width: `${axisPercent(to, axis) - start}%` };
}

/** One row per day on a shared hour axis; shown from tablet width. */
export function WeekTimetable({
  t,
  locale,
  rows,
  today,
  now,
}: {
  t: TranslationFn;
  locale: string;
  rows: DayRow[];
  today: string;
  now: string;
}) {
  const axis = hourAxis(rows.flatMap((row) => row.blocks));
  const hourWidth = { '--cq-hour': `${100 / (axis.to - axis.from)}%` } as CSSProperties;
  return (
    <div className="cq-timetable" style={hourWidth}>
      <div className="cq-timetable-axis" aria-hidden="true">
        {axisTicks(axis).map((hour) => (
          <span key={hour} style={{ left: `${axisPercent(hour, axis)}%` }}>
            {hour}
          </span>
        ))}
      </div>
      <ol>
        {rows.map((row) => {
          const { day, blocks, gaps } = row;
          const isToday = day.date === today;
          return (
            <li key={day.date} aria-current={isToday ? 'date' : undefined}>
              <h2>
                {formatWeekday(day.date, locale)}
                <small>{formatDayMonth(day.date, locale)}</small>
              </h2>
              <div className="cq-timetable-lane">
                <AbsenceNote t={t} day={day} />
                {blocks.map((block) => (
                  <div
                    key={block.id}
                    className={`cq-block cq-block-${block.kind}`}
                    style={span(block.from, block.to, axis)}
                  >
                    <BlockLabel t={t} locale={locale} block={block} />
                  </div>
                ))}
                {gaps.map((gap) => (
                  <div
                    key={gap.from}
                    className="cq-block cq-block-gap"
                    style={span(gap.from, gap.to, axis)}
                  >
                    <span className="cq-sr-only">{t('breakMinutes', { count: gap.minutes })}</span>
                    <span aria-hidden="true">{gap.minutes}</span>
                  </div>
                ))}
                {isToday ? (
                  <div
                    className="cq-now"
                    aria-hidden="true"
                    style={{ left: `${axisPercent(hourOfDay(now, day), axis)}%` }}
                  />
                ) : null}
              </div>
              <p className="cq-timetable-sum">
                {daySum(t, row)}
                <small>{t('target', { hours: formatHours(day.targetHours) })}</small>
              </p>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
