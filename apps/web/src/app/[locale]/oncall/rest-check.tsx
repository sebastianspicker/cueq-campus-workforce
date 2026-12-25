'use client';

import { useState, type FormEvent } from 'react';
import {
  OnCallComplianceCheckSchema,
  type OnCallComplianceCheck,
  type UserProfile,
} from '@cueq/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { FormField } from '../../../components/FormField';
import { StatusBanner } from '../../../components/StatusBanner';
import { useNativeMutation } from '../../../shared/native-hr/use-native-resource';
import { localDateTimeInputToIsoInstant } from '../../../shared/time/datetime-local';
import { formatDateTime, formatNumber } from '../../../shared/time/format';
import { isHrRole, restAnswer, type Candidate } from './oncall-model';
import { PersonSelect } from './person-select';

type Result = { check: OnCallComplianceCheck; start: string };

/** The API lets HR check anybody and everyone else only themselves. */
export function RestCheck({ profile, unitId }: { profile: UserProfile; unitId: string }) {
  const t = useTranslations('pages.oncall');
  const mutation = useNativeMutation();
  const hr = isHrRole(profile.role);
  const [person, setPerson] = useState<Candidate>();
  const [start, setStart] = useState('');
  const [invalid, setInvalid] = useState(false);
  const [result, setResult] = useState<Result | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const nextShiftStart = localDateTimeInputToIsoInstant(start);
    setInvalid(!nextShiftStart);
    setResult(null);
    if (!nextShiftStart) return;
    const query = new URLSearchParams({ nextShiftStart });
    query.set('personId', person?.personId ?? profile.id);
    if (person) query.set('assignmentId', person.assignmentId);
    const check = await mutation.send(
      `/v1/oncall/compliance?${query.toString()}`,
      { method: 'GET' },
      OnCallComplianceCheckSchema,
    );
    if (check) setResult({ check, start: nextShiftStart });
  }

  return (
    <form className="cq-form-stack" aria-labelledby="rest-check" onSubmit={submit}>
      <h2 id="rest-check">{t('rest.title')}</h2>
      <p>{t(hr ? 'rest.introAnyone' : 'rest.introOwn')}</p>
      <div className="cq-block-row">
        {hr && unitId ? (
          <PersonSelect
            unitId={unitId}
            value={person?.assignmentId ?? ''}
            onChange={(next) => {
              setPerson(next);
              setResult(null);
            }}
          />
        ) : null}
        <FormField label={t('rest.start')} error={invalid ? t('form.invalidTime') : null} required>
          <input
            type="datetime-local"
            required
            value={start}
            onChange={(event) => {
              setStart(event.target.value);
              setResult(null);
            }}
          />
        </FormField>
      </div>
      <button type="submit" disabled={mutation.loading}>
        {t('rest.title')}
      </button>
      <StatusBanner error={mutation.error} />
      <div role="status">{result ? <RestResult {...result} /> : null}</div>
    </form>
  );
}

export function RestResult({ check, start }: Result) {
  const t = useTranslations('pages.oncall');
  const locale = useLocale();
  const answer = restAnswer(check, start);
  return (
    <p className="cq-notice">
      {t(`rest.${answer.kind}`, {
        start: formatDateTime(start, locale),
        earliest: 'earliest' in answer ? formatDateTime(answer.earliest, locale) : '',
        hours: formatNumber(check.minimumRestHours, locale),
      })}
    </p>
  );
}
