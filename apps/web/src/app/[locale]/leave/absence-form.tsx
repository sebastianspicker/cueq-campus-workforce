'use client';

import { useState, type FormEvent } from 'react';
import {
  AbsenceSchema,
  AbsenceTypeSchema,
  LeavePreviewSchema,
  type AbsenceType,
} from '@cueq/contracts';
import { useTranslations } from 'next-intl';
import { useSessionContext } from '../../../components/AppWorkspace';
import { FormField } from '../../../components/FormField';
import { SectionCard } from '../../../components/SectionCard';
import { StatusBanner } from '../../../components/StatusBanner';
import {
  useNativeMutation,
  useNativeResource,
} from '../../../shared/native-hr/use-native-resource';

type TranslationFn = ReturnType<typeof useTranslations>;

const EMPTY = { startDate: '', endDate: '', note: '', approverReason: '' };

/** Asks for an absence. The dates start empty: nobody should ask for days they did not choose. */
export function AbsenceForm({ t, after }: { t: TranslationFn; after: () => Promise<unknown> }) {
  const tType = useTranslations('app.status');
  const { profile, assignmentLabel } = useSessionContext();
  const mutation = useNativeMutation();
  const [type, setType] = useState<AbsenceType>('ANNUAL_LEAVE');
  const [draft, setDraft] = useState(EMPTY);
  /** What was sent last; the choice may have changed since. */
  const [sent, setSent] = useState<AbsenceType>(type);
  const field = (key: keyof typeof EMPTY) => ({
    value: draft[key],
    onChange: (event: { target: { value: string } }) =>
      setDraft((old) => ({ ...old, [key]: event.target.value })),
  });
  const problem = (key: string) => (mutation.refused.has(key) ? t('checkField') : null);
  const complete =
    draft.startDate !== '' && draft.endDate !== '' && draft.startDate <= draft.endDate;

  async function submit(event: FormEvent) {
    event.preventDefault();
    await mutation.save(
      '/v1/absences',
      {
        personId: profile?.id,
        type,
        startDate: draft.startDate,
        endDate: draft.endDate,
        note: draft.note.trim() || undefined,
        approverReason: type === 'SICK' ? undefined : draft.approverReason.trim() || undefined,
      },
      AbsenceSchema,
      async () => {
        setSent(type);
        setDraft(EMPTY);
        await after();
      },
    );
  }

  return (
    <SectionCard>
      <h2>{t('newAbsence')}</h2>
      <form className="cq-form-stack" onSubmit={(event) => void submit(event)}>
        <div className="cq-grid-3">
          <FormField label={t('type')} required>
            <select value={type} onChange={(event) => setType(event.target.value as AbsenceType)}>
              {AbsenceTypeSchema.options.map((option) => (
                <option key={option} value={option}>
                  {tType(option)}
                </option>
              ))}
            </select>
          </FormField>
          <FormField label={t('firstDay')} error={problem('startDate')} required>
            <input type="date" required {...field('startDate')} />
          </FormField>
          <FormField label={t('lastDay')} error={problem('endDate')} required>
            <input type="date" required min={draft.startDate || undefined} {...field('endDate')} />
          </FormField>
        </div>
        {type === 'ANNUAL_LEAVE' && complete ? (
          <Preview t={t} startDate={draft.startDate} endDate={draft.endDate} />
        ) : null}
        {t.has(`typeHints.${type}`) ? <p>{t(`typeHints.${type}`)}</p> : null}
        {assignmentLabel ? (
          <p>{t(type === 'SICK' ? 'forAll' : 'forAppointment', { label: assignmentLabel })}</p>
        ) : null}
        <div className="cq-grid-2">
          {type === 'SICK' ? null : (
            <FormField label={t('approverReason')} hint={t('approverReasonHint')}>
              <textarea rows={2} maxLength={500} {...field('approverReason')} />
            </FormField>
          )}
          <FormField label={t('note')} hint={t('noteHint')}>
            <textarea rows={2} maxLength={1000} {...field('note')} />
          </FormField>
        </div>
        <button type="submit" disabled={mutation.loading || !complete}>
          {mutation.loading ? t('sending') : type === 'SICK' ? t('report') : t('request')}
        </button>
      </form>
      <StatusBanner
        error={mutation.error}
        message={mutation.message ? t(sent === 'SICK' ? 'reported' : 'requested') : null}
      />
    </SectionCard>
  );
}

/** What the days cost and what is left of each year they touch. */
function Preview({
  t,
  startDate,
  endDate,
}: {
  t: TranslationFn;
  startDate: string;
  endDate: string;
}) {
  const { data, error } = useNativeResource(
    `/v1/leave-balance/preview?${new URLSearchParams({ startDate, endDate })}`,
    LeavePreviewSchema,
  );
  if (error) return <StatusBanner error={error} />;
  if (!data) return <p role="status">{t('counting')}</p>;
  return (
    <div role="status">
      {data.years.map((year) => (
        <p key={year.year} className={year.availableAfter < 0 ? 'cq-notice' : undefined}>
          {t(year.availableAfter < 0 ? 'previewOver' : 'preview', {
            year: year.year,
            days: year.days,
            left: Math.abs(year.availableAfter),
          })}
        </p>
      ))}
    </div>
  );
}
