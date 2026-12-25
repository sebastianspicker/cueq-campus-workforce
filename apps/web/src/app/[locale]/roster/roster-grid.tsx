'use client';

import type { RosterDetail, RosterShiftDetail } from '@cueq/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { formatDayMonth, formatWeekday } from '../../../shared/time/format';
import { dayOf, peopleRows, rosterDays, shiftName, timeSpan } from './roster-model';

function PersonCell({ shifts, personId }: { shifts: RosterShiftDetail[]; personId: string }) {
  const t = useTranslations('pages.roster');
  const locale = useLocale();
  return (
    <td>
      {shifts.map((shift) => {
        const entry = shift.assignments.find((item) => item.personId === personId);
        if (!entry) return null;
        return (
          <div key={shift.id}>
            {timeSpan(shift, locale)}
            <small>{shiftName(t, shift.shiftType)}</small>
            {entry.absent ? <small>{t('absent')}</small> : null}
          </div>
        );
      })}
    </td>
  );
}

/** People by days; phones get the list by day instead. */
export function RosterGrid({ roster }: { roster: RosterDetail }) {
  const t = useTranslations('pages.roster');
  const locale = useLocale();
  const days = rosterDays(roster);
  const { rows, without } = peopleRows(roster);
  const on = (day: string) => roster.shifts.filter((shift) => dayOf(shift.startTime) === day);
  return (
    <>
      {roster.shifts.length ? (
        <div className="cq-table-scroll cq-roster-grid" tabIndex={0}>
          <table className="cq-data-table">
            <caption className="cq-sr-only">{t('grid.caption')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('grid.person')}</th>
                {days.map((day) => (
                  <th key={day} scope="col" className="cq-nowrap">
                    {formatWeekday(day, locale, true)}
                    <br />
                    {formatDayMonth(day, locale)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((person) => (
                <tr key={person.id}>
                  <th scope="row">{person.name}</th>
                  {days.map((day) => (
                    <PersonCell key={day} shifts={on(day)} personId={person.id} />
                  ))}
                </tr>
              ))}
              <tr>
                <th scope="row">{t('grid.staffing')}</th>
                {days.map((day) => (
                  <td key={day} className="cq-nowrap">
                    {on(day).map((shift) => (
                      <div key={shift.id}>
                        {t('grid.of', {
                          assigned: shift.assignments.length,
                          required: shift.minStaffing,
                        })}
                        <small>{shiftName(t, shift.shiftType)}</small>
                      </div>
                    ))}
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
      ) : null}
      {without.length ? <p>{t('grid.without', { names: without.join('; ') })}</p> : null}
    </>
  );
}
