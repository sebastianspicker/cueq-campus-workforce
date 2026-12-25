'use client';

import { useState } from 'react';
import { AbsenceSchema, type Absence } from '@cueq/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { FormField } from '../../../components/FormField';
import { StatusBadge } from '../../../components/StatusBadge';
import { StatusBanner } from '../../../components/StatusBanner';
import { useNativeMutation } from '../../../shared/native-hr/use-native-resource';
import { addCalendarDays, berlinToday } from '../../../shared/time/calendar-defaults';
import { formatDayRange, formatNumber } from '../../../shared/time/format';

type TranslationFn = ReturnType<typeof useTranslations>;

/**
 * The first day one may still take back oneself, or null. Requests can go back completely; of a
 * granted absence only days that have not begun, and never its first day once that is today.
 */
export function firstRemovableDay(
  absence: Pick<Absence, 'status' | 'startDate' | 'endDate'>,
  today: string,
): string | null {
  if (absence.status === 'REQUESTED') return absence.startDate;
  if (absence.status !== 'APPROVED') return null;
  if (absence.startDate > today) return absence.startDate;
  const first = absence.startDate === today ? addCalendarDays(today, 1) : today;
  return first <= absence.endDate ? first : null;
}

export function AbsenceList({
  t,
  absences,
  after,
}: {
  t: TranslationFn;
  absences: Absence[];
  after: () => Promise<unknown>;
}) {
  const locale = useLocale();
  const tKind = useTranslations('app.status');
  const mutation = useNativeMutation();
  const [changing, setChanging] = useState<{ absence: Absence; from: string } | null>(null);
  const today = berlinToday();
  if (!absences.length) return <p>{t('noAbsences')}</p>;
  return (
    <>
      <StatusBanner error={mutation.error} message={mutation.message ? t('takenBack') : null} />
      <div className="cq-table-scroll">
        <table className="cq-data-table">
          <thead>
            <tr>
              <th scope="col">{t('period')}</th>
              <th scope="col">{t('type')}</th>
              <th scope="col">{t('days')}</th>
              <th scope="col">{t('state')}</th>
            </tr>
          </thead>
          <tbody>
            {absences.map((absence) => {
              const from = firstRemovableDay(absence, today);
              return (
                <tr key={absence.id}>
                  <th scope="row">{formatDayRange(absence.startDate, absence.endDate, locale)}</th>
                  <td>{tKind(absence.type)}</td>
                  <td>{formatNumber(absence.days, locale)}</td>
                  <td className="cq-state-cell">
                    <StatusBadge status={absence.status} />
                    {absence.changeRequestId ? (
                      t('changeWaiting')
                    ) : from ? (
                      <button
                        type="button"
                        className="cq-btn-link"
                        disabled={mutation.loading}
                        onClick={() => setChanging({ absence, from })}
                      >
                        {t('takeBack')}
                      </button>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {changing ? (
        <TakeBackDialog
          t={t}
          {...changing}
          onClose={() => setChanging(null)}
          onConfirm={(path, body) => mutation.save(path, body, AbsenceSchema, after)}
        />
      ) : null}
    </>
  );
}

function TakeBackDialog({
  t,
  absence,
  from,
  onClose,
  onConfirm,
}: {
  t: TranslationFn;
  absence: Absence;
  from: string;
  onClose: () => void;
  onConfirm: (path: string, body: unknown) => unknown;
}) {
  const [first, setFirst] = useState(from);
  const [last, setLast] = useState(absence.endDate);
  const granted = absence.status === 'APPROVED';
  const whole = first === absence.startDate && last === absence.endDate;
  return (
    <ConfirmDialog
      title={t('takeBackTitle')}
      confirmLabel={t(granted ? 'askTakeBack' : 'takeBack')}
      onClose={onClose}
      onConfirm={() =>
        whole
          ? onConfirm(`/v1/absences/${absence.id}/cancel`, {})
          : onConfirm(`/v1/absences/${absence.id}/remove-days`, { from: first, to: last })
      }
    >
      <p>{t(granted ? 'takeBackGranted' : 'takeBackRequested')}</p>
      <div className="cq-grid-2">
        <FormField label={t('firstDay')}>
          <input
            type="date"
            required
            min={from}
            max={last}
            value={first}
            onChange={(event) => setFirst(event.target.value)}
          />
        </FormField>
        <FormField label={t('lastDay')}>
          <input
            type="date"
            required
            min={first}
            max={absence.endDate}
            value={last}
            onChange={(event) => setLast(event.target.value)}
          />
        </FormField>
      </div>
    </ConfirmDialog>
  );
}
