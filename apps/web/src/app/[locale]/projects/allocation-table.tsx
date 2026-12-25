'use client';

import { useState } from 'react';
import { ProjectAllocationSchema, type ProjectAllocation } from '@cueq/contracts';
import type { useTranslations } from 'next-intl';
import { useLocale } from 'next-intl';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { FormField } from '../../../components/FormField';
import { StatusBanner } from '../../../components/StatusBanner';
import { useNativeMutation } from '../../../shared/native-hr/use-native-resource';
import { formatDay } from '../../../shared/time/format';
import { duration, parseDuration } from './project-logic';

type TranslationFn = ReturnType<typeof useTranslations>;

export function AllocationTable({
  t,
  allocations,
  error,
  busy,
  onChange,
  after,
}: {
  t: TranslationFn;
  allocations: ProjectAllocation[];
  error: string | null;
  busy: boolean;
  onChange: (entry: ProjectAllocation, minutes: number, note: string | null) => unknown;
  after: () => Promise<unknown>;
}) {
  const locale = useLocale();
  const release = useNativeMutation();
  const [editing, setEditing] = useState<ProjectAllocation | null>(null);
  const [releasing, setReleasing] = useState<ProjectAllocation | null>(null);
  const dayOf = (entry: ProjectAllocation) =>
    entry.bookingStartTime ? formatDay(entry.bookingStartTime, locale) : '';
  const nameOf = (entry: ProjectAllocation) => ({
    project: `${entry.projectCode ?? ''} ${entry.projectName ?? ''}`,
    day: dayOf(entry),
  });
  return (
    <>
      <h3>{t('booked')}</h3>
      <StatusBanner
        error={error ?? release.error}
        message={release.message ? t('released') : null}
      />
      {allocations.length ? (
        <div className="cq-table-scroll">
          <table className="cq-data-table">
            <thead>
              <tr>
                <th scope="col">{t('day')}</th>
                <th scope="col">{t('project')}</th>
                <th scope="col">{t('time')}</th>
                <th scope="col">{t('note')}</th>
                <th scope="col">
                  <span className="cq-sr-only">{t('change')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {allocations.map((entry) => (
                <tr key={entry.id}>
                  <th scope="row">{dayOf(entry)}</th>
                  <td>{nameOf(entry).project}</td>
                  <td>{duration(entry.minutes)}</td>
                  <td>{entry.note}</td>
                  <td className="cq-inline-actions">
                    <button
                      type="button"
                      className="cq-btn-link"
                      aria-label={t('changeEntry', nameOf(entry))}
                      onClick={() => setEditing(entry)}
                    >
                      {t('change')}
                    </button>
                    <button
                      type="button"
                      className="cq-btn-link"
                      aria-label={t('releaseEntry', nameOf(entry))}
                      onClick={() => setReleasing(entry)}
                    >
                      {t('release')}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p>{t('nothingBooked')}</p>
      )}
      {editing ? (
        <EditAllocation
          key={editing.id}
          t={t}
          title={t('changeEntry', nameOf(editing))}
          entry={editing}
          busy={busy}
          onClose={() => setEditing(null)}
          onSave={onChange}
        />
      ) : null}
      {releasing ? (
        <ConfirmDialog
          title={t('releaseEntry', nameOf(releasing))}
          confirmLabel={t('release')}
          onClose={() => setReleasing(null)}
          onConfirm={() =>
            release.save(
              `/v1/projects/time/allocations/${releasing.id}/release`,
              {},
              ProjectAllocationSchema,
              after,
            )
          }
        >
          <p>{t('releaseEffect', { time: duration(releasing.minutes) })}</p>
        </ConfirmDialog>
      ) : null}
    </>
  );
}

function EditAllocation({
  t,
  title,
  entry,
  busy,
  onSave,
  onClose,
}: {
  t: TranslationFn;
  title: string;
  entry: ProjectAllocation;
  busy: boolean;
  onSave: (entry: ProjectAllocation, minutes: number, note: string | null) => unknown;
  onClose: () => void;
}) {
  const [time, setTime] = useState(() => duration(entry.minutes));
  const [note, setNote] = useState(entry.note ?? '');
  const minutes = parseDuration(time);
  return (
    <form
      className="cq-form-stack"
      onSubmit={(event) => {
        event.preventDefault();
        if (minutes === null) return;
        void onSave(entry, minutes, note.trim() || null);
        onClose();
      }}
    >
      <h4>{title}</h4>
      <div className="cq-grid-2">
        <FormField
          label={t('timeToBook')}
          error={minutes === null ? t('durationFormat') : null}
          required
        >
          <input
            value={time}
            required
            autoFocus
            onChange={(event) => setTime(event.target.value)}
          />
        </FormField>
        <FormField label={t('note')}>
          <input value={note} maxLength={2000} onChange={(event) => setNote(event.target.value)} />
        </FormField>
      </div>
      <div className="cq-inline-actions">
        <button type="submit" disabled={busy || minutes === null}>
          {t('save')}
        </button>
        <button type="button" className="cq-btn-secondary" onClick={onClose}>
          {t('close')}
        </button>
      </div>
    </form>
  );
}
