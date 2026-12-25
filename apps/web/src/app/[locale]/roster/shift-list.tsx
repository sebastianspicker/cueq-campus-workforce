'use client';

import type { RosterDetail } from '@cueq/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { byDay, dayTitle, type ShiftProblem } from './roster-model';
import { ShiftCard } from './shift-card';

/** The shifts day by day: the phone view, and where planners change them on any screen. */
export function ShiftList({
  roster,
  editable,
  problems,
  onDone,
}: {
  roster: RosterDetail;
  editable: boolean;
  problems: Map<string, ShiftProblem[]>;
  onDone: (message: string) => unknown;
}) {
  const t = useTranslations('pages.roster');
  const locale = useLocale();
  if (!roster.shifts.length) return <p>{t('shifts.none')}</p>;
  return (
    <div className="cq-roster-days" data-editable={editable || undefined}>
      <h3>{t('shifts.title')}</h3>
      <ul className="cq-checks">
        {byDay(roster.shifts).map(({ day, items }) => (
          <li key={day}>
            <h4>{dayTitle(day, locale)}</h4>
            {items.map((shift) => (
              <ShiftCard
                key={shift.id}
                roster={roster}
                shift={shift}
                editable={editable}
                problems={problems.get(shift.id) ?? []}
                onDone={onDone}
              />
            ))}
          </li>
        ))}
      </ul>
    </div>
  );
}
