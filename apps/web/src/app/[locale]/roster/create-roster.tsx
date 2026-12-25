'use client';

import { useState, type FormEvent } from 'react';
import { RosterDetailSchema, RosterPageSchema, type RosterDetail } from '@cueq/contracts';
import { useTranslations } from 'next-intl';
import { FormField } from '../../../components/FormField';
import { StatusBanner } from '../../../components/StatusBanner';
import { useApiContext } from '../../../platform/http/api-context';
import { useNativeMutation } from '../../../shared/native-hr/use-native-resource';
import { newPeriod } from './roster-model';

export function CreateRoster({
  unitId,
  onCreated,
}: {
  unitId: string;
  onCreated: (roster: RosterDetail, message: string) => void;
}) {
  const t = useTranslations('pages.roster');
  const { apiRequest } = useApiContext();
  const mutation = useNativeMutation();
  const [first, setFirst] = useState('');
  const [last, setLast] = useState('');
  const [problem, setProblem] = useState<'order' | 'tooLong' | 'overlap' | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const period = newPeriod(first, last);
    setProblem(period.problem);
    if (period.problem) return;
    const { periodStart, periodEnd } = period;
    // The API would refuse this in English; a failed look-up leaves the decision to it.
    const query = new URLSearchParams({
      organizationUnitId: unitId,
      from: periodStart,
      to: periodEnd,
    });
    const existing = await apiRequest(`/v1/rosters?${query.toString()}`, RosterPageSchema).catch(
      () => null,
    );
    if (existing?.items.some((roster) => roster.status !== 'CLOSED')) {
      setProblem('overlap');
      return;
    }
    const created = await mutation.save(
      '/v1/rosters',
      { organizationUnitId: unitId, periodStart, periodEnd },
      RosterDetailSchema,
    );
    if (!created) return;
    setFirst('');
    setLast('');
    onCreated(created, t('create.done'));
  }

  return (
    <form className="cq-form-stack" aria-labelledby="create-roster" onSubmit={submit}>
      <h2 id="create-roster">{t('create.title')}</h2>
      <div className="cq-block-row">
        <FormField label={t('create.first')} required>
          <input type="date" required value={first} onChange={(e) => setFirst(e.target.value)} />
        </FormField>
        <FormField
          label={t('create.last')}
          error={problem ? t(`create.${problem}`) : null}
          required
        >
          <input
            type="date"
            required
            min={first || undefined}
            value={last}
            onChange={(e) => setLast(e.target.value)}
          />
        </FormField>
      </div>
      <StatusBanner error={mutation.error} />
      <button type="submit" disabled={mutation.loading}>
        {t('create.submit')}
      </button>
    </form>
  );
}
