import Link from 'next/link';
import type { useTranslations } from 'next-intl';
import { useTranslations as useMessages } from 'next-intl';
import { formatHours, formatTime } from '../../../shared/time/format';
import { correctionPath } from '../bookings/correction-link';
import type { DayBlock, WeekDay } from './week-layout';
import type { DayRow } from './week-view';

type TranslationFn = ReturnType<typeof useTranslations>;

/** A day with a missing end has no total yet. */
export function daySum(t: TranslationFn, { blocks, hours }: DayRow): string {
  return blocks.some((block) => block.kind === 'missing') ? t('sumOpen') : formatHours(hours);
}

/** Start and end at the edges of the block, or as one sentence when `inline`. */
export function BlockLabel({
  t,
  locale,
  block,
  inline = false,
}: {
  t: TranslationFn;
  locale: string;
  block: DayBlock;
  inline?: boolean;
}) {
  const start = block.startTime ? formatTime(block.startTime, locale) : null;
  const end = block.endTime ? formatTime(block.endTime, locale) : null;
  const named = !['WORK', 'PAUSE'].includes(block.category);
  if (block.kind === 'missing') {
    return (
      <>
        <span>{start ? t('endMissingSince', { time: start }) : t('endMissing')}</span>
        <Link href={correctionPath(locale, block.id)}>{t('addEnd')}</Link>
      </>
    );
  }
  const from = start ?? t('fromDayBefore');
  const to = end ?? t('untilNextDay');
  return (
    <>
      {block.kind === 'pause' ? <span>{t('break')}</span> : null}
      {named ? <span>{t(`category.${block.category}`)}</span> : null}
      {block.kind === 'running' ? (
        <span>{inline && start ? t('since', { time: start }) : from}</span>
      ) : inline ? (
        <span>{t('fromTo', { from, to })}</span>
      ) : (
        <>
          <span>{from}</span>
          <span className="cq-sr-only">{t('to')}</span>
          <span>{to}</span>
        </>
      )}
    </>
  );
}

/** Holiday or absence of a day, always in words. */
export function AbsenceNote({ t, day }: { t: TranslationFn; day: WeekDay }) {
  const status = useMessages('app.status');
  if (day.absence) {
    const type = status(day.absence.type);
    const approved = day.absence.status === 'APPROVED';
    return (
      <p className="cq-day-note" data-open={approved ? undefined : true}>
        {approved
          ? type
          : day.absence.waitingFor
            ? t('absenceWaiting', { type, name: day.absence.waitingFor })
            : t('absenceRequested', { type })}
      </p>
    );
  }
  if (day.holiday) return <p className="cq-day-note">{t('holiday')}</p>;
  return day.employed ? null : <p className="cq-day-note">{t('notEmployed')}</p>;
}
