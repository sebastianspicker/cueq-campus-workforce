'use client';

import { useLocale, useTranslations } from 'next-intl';
import {
  EmploymentGroupPageSchema,
  HolidayCalendarPageSchema,
  HolidayCalendarSchema,
} from '@cueq/contracts';
import { NativeForm } from '../../../shared/native-hr/native-form';
import { NativePanel } from '../../../shared/native-hr/native-panels';
import { useNativeCollection } from '../../../shared/native-hr/use-native-resource';
import { formatDay, formatNumber } from '../../../shared/time/format';
import { calendarFields, CalendarInput } from './employment-fields';
import { LeaveGroupForm } from './leave-group-form';

export function EmploymentConfiguration() {
  const t = useTranslations('pages.employment');
  const locale = useLocale();
  const groups = useNativeCollection('/v1/employment/groups', EmploymentGroupPageSchema);
  const calendars = useNativeCollection('/v1/employment/calendars', HolidayCalendarPageSchema);
  return (
    <>
      <NativePanel
        title="groups"
        phase={groups.phase}
        refreshing={groups.refreshing}
        error={groups.error}
        reload={groups.load}
        more={groups.data?.nextCursor ? groups.more : undefined}
      >
        {groups.data?.items.length ? (
          <ul className="cq-list-stack">
            {groups.data.items.map((group) => {
              const days = group.leavePolicy['annualEntitlementDays'];
              return (
                <li key={group.id}>
                  <strong>{`${group.name} (${group.version})`}</strong>
                  {typeof days === 'number' ? (
                    <p>{t('entitlement', { days: formatNumber(days, locale) })}</p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : (
          <p>{t('noGroups')}</p>
        )}
        <details>
          <summary>{t('createGroup')}</summary>
          <LeaveGroupForm after={groups.load} />
        </details>
      </NativePanel>
      <NativePanel
        title="calendars"
        phase={calendars.phase}
        refreshing={calendars.refreshing}
        error={calendars.error}
        reload={calendars.load}
        more={calendars.data?.nextCursor ? calendars.more : undefined}
      >
        {calendars.data?.items.length ? (
          <ul className="cq-list-stack">
            {calendars.data.items.map((calendar) => (
              <li key={calendar.id}>
                <details>
                  <summary>{`${calendar.name} (${calendar.version})`}</summary>
                  <p>
                    {calendar.holidayDates.length
                      ? calendar.holidayDates.map((day) => formatDay(day, locale)).join(', ')
                      : t('statutoryOnly')}
                  </p>
                </details>
              </li>
            ))}
          </ul>
        ) : (
          <p>{t('noCalendars')}</p>
        )}
        <details>
          <summary>{t('createCalendar')}</summary>
          <NativeForm
            path="/v1/employment/calendars"
            inputSchema={CalendarInput}
            responseSchema={HolidayCalendarSchema}
            fields={calendarFields}
            submitLabel="employmentCreateCalendar"
            after={calendars.load}
          />
        </details>
      </NativePanel>
    </>
  );
}
