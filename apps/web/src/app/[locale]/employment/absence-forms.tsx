'use client';

import { useState, type FormEvent } from 'react';
import { AbsenceSchema, AbsenceTypeSchema, type Absence } from '@cueq/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { FormField } from '../../../components/FormField';
import { StatusBanner } from '../../../components/StatusBanner';
import { DetailHeading } from '../../../shared/native-hr/detail-heading';
import { useNativeMutation } from '../../../shared/native-hr/use-native-resource';
import { DayFields } from '../../../shared/time/day-fields';
import { formatDayRange } from '../../../shared/time/format';

const EMPTY = { type: '', first: '', last: '', reason: '' };

export function EnterAbsence({
  personId,
  assignmentId,
  after,
}: {
  personId: string;
  assignmentId: string;
  after: () => Promise<unknown>;
}) {
  const t = useTranslations('pages.employment');
  const tStatus = useTranslations('app.status');
  const mutation = useNativeMutation();
  const [draft, setDraft] = useState(EMPTY);
  const [saved, setSaved] = useState<Absence['status'] | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaved(null);
    const absence = await mutation.save(
      '/v1/absences',
      {
        personId,
        assignmentId,
        type: draft.type,
        startDate: draft.first,
        endDate: draft.last,
        note: draft.reason.trim(),
      },
      AbsenceSchema,
      after,
    );
    if (!absence) return;
    setSaved(absence.status);
    setDraft(EMPTY);
  }

  return (
    <details>
      <summary>{t('absences.enter')}</summary>
      <form className="cq-native-form" onSubmit={(event) => void submit(event)}>
        <fieldset disabled={mutation.loading}>
          <div className="cq-grid-3">
            <FormField label={t('absences.kind')} required>
              <select
                required
                value={draft.type}
                onChange={(event) => setDraft({ ...draft, type: event.target.value })}
              >
                <option value="">{t('absences.choose')}</option>
                {AbsenceTypeSchema.options.map((type) => (
                  <option key={type} value={type}>
                    {tStatus(type)}
                  </option>
                ))}
              </select>
            </FormField>
            <DayFields
              first={draft.first}
              last={draft.last}
              min=""
              max=""
              onChange={(days) => setDraft({ ...draft, ...days })}
            />
          </div>
          <FormField label={t('absences.reason')} hint={t('absences.reasonHint')} required>
            <textarea
              required
              rows={2}
              maxLength={1000}
              value={draft.reason}
              onChange={(event) => setDraft({ ...draft, reason: event.target.value })}
            />
          </FormField>
          <button type="submit">{t('absences.enter')}</button>
        </fieldset>
      </form>
      <StatusBanner
        error={mutation.error}
        message={saved ? t(saved === 'APPROVED' ? 'absences.entered' : 'absences.requested') : null}
      />
    </details>
  );
}

export function RemoveAbsenceDays({
  absence,
  onClose,
  after,
}: {
  absence: Absence;
  onClose: () => void;
  after: () => Promise<unknown>;
}) {
  const t = useTranslations('pages.employment');
  const tStatus = useTranslations('app.status');
  const locale = useLocale();
  const mutation = useNativeMutation();
  const [days, setDays] = useState({ first: absence.startDate, last: absence.endDate });
  const [asking, setAsking] = useState(false);
  const [done, setDone] = useState(false);
  const kind = tStatus(absence.type);
  const range = formatDayRange(
    days.first || absence.startDate,
    days.last || absence.endDate,
    locale,
  );
  return (
    <div className="cq-space-top-lg">
      <DetailHeading>{t('absences.removeFrom', { kind })}</DetailHeading>
      <form
        className="cq-native-form"
        onSubmit={(event) => {
          event.preventDefault();
          setAsking(true);
        }}
      >
        <fieldset disabled={mutation.loading || done}>
          <div className="cq-grid-2">
            <DayFields
              {...days}
              min={absence.startDate}
              max={absence.endDate}
              onChange={(change) => setDays({ ...days, ...change })}
            />
          </div>
          <div className="cq-inline-actions">
            <button type="submit">{t('absences.remove')}</button>
            <button type="button" className="cq-btn-secondary" onClick={onClose}>
              {t('absences.close')}
            </button>
          </div>
        </fieldset>
      </form>
      <StatusBanner error={mutation.error} message={done ? t('absences.removed') : null} />
      {asking ? (
        <ConfirmDialog
          title={t('absences.removeTitle', { kind })}
          confirmLabel={t('absences.remove')}
          danger
          reason={{ label: t('absences.reason'), minLength: 1 }}
          onClose={() => setAsking(false)}
          onConfirm={async (reason) => {
            const changed = await mutation.save(
              `/v1/absences/${absence.id}/remove-days`,
              { from: days.first, to: days.last, reason },
              AbsenceSchema,
              after,
            );
            if (changed) setDone(true);
          }}
        >
          <p>{t('absences.removeEffect', { range })}</p>
        </ConfirmDialog>
      ) : null}
    </div>
  );
}
