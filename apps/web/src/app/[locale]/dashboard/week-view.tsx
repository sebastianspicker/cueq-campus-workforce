'use client';

import { useEffect, useState } from 'react';
import { useLocale, type useTranslations } from 'next-intl';
import type { WeekPlan } from '@cueq/contracts';
import { PageTitle } from '../../../components/PageTitle';
import { StatusBanner } from '../../../components/StatusBanner';
import { addCalendarDays, berlinToday } from '../../../shared/time/calendar-defaults';
import { formatDayRange, formatTime } from '../../../shared/time/format';
import type { useWeek } from './use-week';
import { WeekAccounts, WeekOpenItems } from './week-accounts';
import { WeekPhone } from './week-phone';
import { WeekTimetable } from './week-timetable';
import { dayBlocks, dayGaps, visibleDays, workedHours, type WeekDay } from './week-layout';

type TranslationFn = ReturnType<typeof useTranslations>;

/** Moves the "now" line; a new calendar day needs a new plan. */
function useServerNow(plan: WeekPlan, clockOffset: number, onNewDay: () => void): string {
  const [now, setNow] = useState(plan.now);
  useEffect(() => {
    const tick = () => {
      const next = new Date(Date.now() + clockOffset);
      setNow(next.toISOString());
      if (berlinToday(next) !== plan.today) onNewDay();
    };
    tick();
    const timer = window.setInterval(tick, 30_000);
    return () => window.clearInterval(timer);
  }, [clockOffset, onNewDay, plan.today]);
  return now;
}

export interface DayRow {
  day: WeekDay;
  blocks: ReturnType<typeof dayBlocks>;
  gaps: ReturnType<typeof dayGaps>;
  hours: number;
}

export function WeekView({
  t,
  week,
  plan,
}: {
  t: TranslationFn;
  week: ReturnType<typeof useWeek>;
  plan: WeekPlan;
}) {
  const locale = useLocale();
  const reload = week.reload;
  const now = useServerNow(plan, week.clockOffset, reload);
  const runningId = plan.running?.endable ? plan.running.id : null;
  const rows: DayRow[] = visibleDays(plan).map((day) => {
    const blocks = dayBlocks(day, now, runningId);
    return { day, blocks, gaps: dayGaps(blocks), hours: workedHours(day, blocks, plan.now, now) };
  });
  const monday = plan.days[0]?.date ?? plan.today;
  const sunday = plan.days[6]?.date ?? plan.today;
  const isCurrentWeek = monday <= plan.today && plan.today <= sunday;
  const shared = { t, locale, rows, today: plan.today, now };

  return (
    <div className="cq-week">
      <PageTitle>{t('weekTitle', { number: plan.weekNumber })}</PageTitle>
      <header className="cq-page-header">
        <div>
          <h1>{t('weekTitle', { number: plan.weekNumber })}</h1>
          <p>{formatDayRange(monday, sunday, locale)}</p>
        </div>
        <div className="cq-week-punch">
          {runningId && plan.running ? (
            <p>{t('runningSince', { time: formatTime(plan.running.startTime, locale) })}</p>
          ) : null}
          <button
            type="button"
            className="cq-btn-punch"
            disabled={week.saving}
            onClick={() => void (runningId ? week.clockOut() : week.clockIn())}
          >
            {t(runningId ? 'clockOut' : 'clockIn')}
          </button>
        </div>
      </header>

      <StatusBanner message={week.message} error={week.error} />

      <nav className="cq-week-nav" aria-label={t('weekNavigation')}>
        <button
          type="button"
          className="cq-btn-secondary cq-btn-sm"
          onClick={() => week.show(addCalendarDays(monday, -7))}
        >
          {t('previousWeek')}
        </button>
        <button
          type="button"
          className="cq-btn-secondary cq-btn-sm"
          disabled={isCurrentWeek}
          onClick={() => week.show(null)}
        >
          {t('currentWeek')}
        </button>
        <button
          type="button"
          className="cq-btn-secondary cq-btn-sm"
          onClick={() => week.show(addCalendarDays(monday, 7))}
        >
          {t('nextWeek')}
        </button>
      </nav>

      <WeekTimetable {...shared} />
      <WeekPhone key={monday} {...shared} />

      <div className="cq-week-foot">
        <WeekAccounts t={t} locale={locale} plan={plan} leave={week.leave} />
        <WeekOpenItems t={t} locale={locale} plan={plan} />
      </div>
    </div>
  );
}
