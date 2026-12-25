'use client';

/** Puts recorded attendance on projects: choose the project once, then one button per booking. */
import { useState, type FormEvent } from 'react';
import {
  ProjectAllocationPageSchema,
  ProjectAllocationSchema,
  ProjectPageSchema,
  UnallocatedBookingPageSchema,
  type UnallocatedBooking,
} from '@cueq/contracts';
import type { useTranslations } from 'next-intl';
import { useLocale } from 'next-intl';
import { FormField } from '../../../components/FormField';
import { StatusBanner } from '../../../components/StatusBanner';
import { ResourceSection } from '../../../shared/native-hr/resource-section';
import { useComplete } from '../../../shared/native-hr/use-complete';
import {
  useNativeCollection,
  useNativeMutation,
} from '../../../shared/native-hr/use-native-resource';
import { berlinMonth } from '../../../shared/time/calendar-defaults';
import { formatDay, formatTime } from '../../../shared/time/format';
import { MonthField } from '../../../shared/time/month-field';
import { AllocationTable } from './allocation-table';
import { duration, monthInstants, parseDuration, totalMinutes } from './project-logic';

type TranslationFn = ReturnType<typeof useTranslations>;

const UnallocatedRowsSchema = UnallocatedBookingPageSchema.transform((page) => ({
  ...page,
  items: page.items.map((item) => ({ ...item, id: item.bookingId })),
}));

export function MyTime({ t, assignmentId }: { t: TranslationFn; assignmentId: string }) {
  const [month, setMonth] = useState(() => berlinMonth());
  const query = new URLSearchParams({ assignmentId, ...monthInstants(month) });
  const open = useNativeCollection(`/v1/projects/time/unallocated?${query}`, UnallocatedRowsSchema);
  const booked = useNativeCollection(
    `/v1/projects/time/allocations?${query}`,
    ProjectAllocationPageSchema,
  );
  const projects = useNativeCollection('/v1/projects?archived=false', ProjectPageSchema);
  useComplete(projects);
  // More time on a project is added to what is there, so all of it has to be known.
  const complete = useComplete(booked);
  const mutation = useNativeMutation();
  const [choice, setChoice] = useState('');
  const options = projects.data?.items ?? [];
  const projectId = choice || (options.length === 1 ? (options[0]?.id ?? '') : '');
  const reload = () => Promise.all([open.load(), booked.load()]);
  const save = (bookingId: string, project: string, minutes: number, note: string | null) =>
    mutation.save(
      '/v1/projects/time/allocations',
      { bookingId, projectId: project, assignmentId, minutes, note },
      ProjectAllocationSchema,
      reload,
    );

  return (
    <ResourceSection
      title={t('myTime')}
      resource={open}
      empty={!open.data?.items.length && t('nothingOpen')}
      toolbar={
        <>
          <p>{t('myTimeIntro')}</p>
          <div className="cq-grid-2">
            <MonthField label={t('month')} value={month} onChange={setMonth} />
            <FormField label={t('bookOn')} required>
              <select value={projectId} onChange={(event) => setChoice(event.target.value)}>
                <option value="">{t('chooseProject')}</option>
                {options.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.code} {project.name}
                  </option>
                ))}
              </select>
            </FormField>
          </div>
        </>
      }
    >
      <StatusBanner error={mutation.error} message={mutation.message ? t('timeSaved') : null} />
      {open.data?.items.length ? (
        <ul className="cq-list-stack">
          {open.data.items.map((booking) => (
            <OpenBooking
              key={`${booking.bookingId}:${booking.unallocatedMinutes}`}
              t={t}
              booking={booking}
              disabled={!projectId || !complete || mutation.loading}
              onBook={(minutes) =>
                save(
                  booking.bookingId,
                  projectId,
                  totalMinutes(booked.data?.items ?? [], booking.bookingId, projectId, minutes),
                  booked.data?.items.find(
                    (entry) =>
                      entry.bookingId === booking.bookingId && entry.projectId === projectId,
                  )?.note ?? null,
                )
              }
            />
          ))}
        </ul>
      ) : null}
      <AllocationTable
        t={t}
        allocations={booked.data?.items.filter((entry) => entry.minutes > 0) ?? []}
        error={booked.error}
        busy={mutation.loading}
        onChange={(entry, minutes, note) => save(entry.bookingId, entry.projectId, minutes, note)}
        after={reload}
      />
    </ResourceSection>
  );
}

function OpenBooking({
  t,
  booking,
  disabled,
  onBook,
}: {
  t: TranslationFn;
  booking: UnallocatedBooking;
  disabled: boolean;
  onBook: (minutes: number) => unknown;
}) {
  const locale = useLocale();
  const [time, setTime] = useState(() => duration(booking.unallocatedMinutes));
  const day = formatDay(booking.startTime, locale);
  const minutes = parseDuration(time);
  const tooMuch = minutes !== null && minutes > booking.unallocatedMinutes;
  function submit(event: FormEvent) {
    event.preventDefault();
    if (minutes !== null && !tooMuch) void onBook(minutes);
  }
  return (
    <li className="cq-list-item">
      <form className="cq-inline-actions" onSubmit={submit}>
        <p>
          <strong>{day}</strong>
          <br />
          {t('bookingSpan', {
            from: formatTime(booking.startTime, locale),
            to: formatTime(booking.endTime, locale),
            open: duration(booking.unallocatedMinutes),
          })}
        </p>
        <FormField
          label={t('timeToBook')}
          error={minutes === null ? t('durationFormat') : tooMuch ? t('tooMuch') : null}
        >
          <input
            value={time}
            required
            inputMode="text"
            size={6}
            onChange={(event) => setTime(event.target.value)}
          />
        </FormField>
        <button
          type="submit"
          disabled={disabled || minutes === null || tooMuch}
          aria-label={t('bookDay', { day, from: formatTime(booking.startTime, locale) })}
        >
          {t('book')}
        </button>
      </form>
    </li>
  );
}
