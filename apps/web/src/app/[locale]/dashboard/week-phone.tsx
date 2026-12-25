'use client';

import { useState } from 'react';
import type { useTranslations } from 'next-intl';
import { formatDayMonth, formatHours, formatWeekday } from '../../../shared/time/format';
import { AbsenceNote, BlockLabel, daySum } from './week-labels';
import { axisPercent, axisTicks, hourAxis, hourOfDay } from './week-layout';
import type { DayRow } from './week-view';

type TranslationFn = ReturnType<typeof useTranslations>;

/** One day at a time on an upright axis; shown on narrow screens. */
export function WeekPhone({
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
  const [selected, setSelected] = useState(today);
  const row = rows.find(({ day }) => day.date === selected) ?? rows[0];
  if (!row) return null;
  const { day, blocks, gaps } = row;
  const axis = hourAxis(blocks);
  const place = (from: number, to: number) => {
    const start = axisPercent(from, axis);
    return { top: `${start}%`, height: `${axisPercent(to, axis) - start}%` };
  };
  return (
    <div className="cq-day-view">
      <div className="cq-day-strip" role="group" aria-label={t('chooseDay')}>
        {rows.map((entry) => (
          <button
            key={entry.day.date}
            type="button"
            aria-pressed={entry === row}
            aria-label={`${formatWeekday(entry.day.date, locale)}, ${formatDayMonth(entry.day.date, locale)}`}
            data-due={entry.blocks.some((block) => block.kind === 'missing') || undefined}
            onClick={() => setSelected(entry.day.date)}
          >
            {formatWeekday(entry.day.date, locale, true)}
            <b>{Number(entry.day.date.slice(8))}</b>
          </button>
        ))}
      </div>
      <h2>
        {formatWeekday(day.date, locale)}
        <small>
          {t('sumOfTarget', { sum: daySum(t, row), target: formatHours(day.targetHours) })}
        </small>
      </h2>
      <AbsenceNote t={t} day={day} />
      <div className="cq-day-lane">
        {axisTicks(axis).map((hour) => (
          <i key={hour} aria-hidden="true" style={{ top: `${axisPercent(hour, axis)}%` }}>
            {hour}
          </i>
        ))}
        {blocks.map((block) => (
          <div
            key={block.id}
            className={`cq-block cq-block-${block.kind}`}
            style={place(block.from, block.to)}
          >
            <BlockLabel t={t} locale={locale} block={block} inline />
          </div>
        ))}
        {gaps.map((gap) => (
          <div key={gap.from} className="cq-block cq-block-gap" style={place(gap.from, gap.to)}>
            {t('breakMinutes', { count: gap.minutes })}
          </div>
        ))}
        {day.date === today ? (
          <div
            className="cq-now"
            aria-hidden="true"
            style={{ top: `${axisPercent(hourOfDay(now, day), axis)}%` }}
          />
        ) : null}
      </div>
    </div>
  );
}
