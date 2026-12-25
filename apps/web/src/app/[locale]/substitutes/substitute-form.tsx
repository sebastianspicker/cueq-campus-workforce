'use client';

import { useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { WorkflowDelegationRuleSchema, type WorkflowType } from '@cueq/contracts';
import { FormField } from '../../../components/FormField';
import { SectionCard } from '../../../components/SectionCard';
import { StatusBanner } from '../../../components/StatusBanner';
import { PersonPicker } from '../../../shared/native-hr/person-picker';
import { useNativeMutation } from '../../../shared/native-hr/use-native-resource';
import { berlinToday } from '../../../shared/time/calendar-defaults';
import { DelegateChoice, KindChoice } from './substitute-choices';
import { kindsLeft, period, ruleKinds } from './substitute-logic';
import { useCandidates } from './use-candidates';

const EMPTY = { from: '', to: '', delegateId: '' };

export function SubstituteForm({
  ownerId,
  reload,
}: {
  ownerId: string | null;
  reload: () => Promise<unknown>;
}) {
  const t = useTranslations('pages.substitutes');
  const mutation = useNativeMutation();
  const [chosenOwner, setChosenOwner] = useState('');
  const [draft, setDraft] = useState(EMPTY);
  /** Null stands for all requests. */
  const [kinds, setKinds] = useState<WorkflowType[] | null>(null);
  const delegatorId = ownerId ?? chosenOwner;
  const candidates = useCandidates(delegatorId);
  const change = (part: Partial<typeof EMPTY>) => setDraft((old) => ({ ...old, ...part }));

  async function create(event: FormEvent) {
    event.preventDefault();
    if (!candidates.people || kinds?.length === 0) return;
    const body = {
      delegatorId,
      delegateId: draft.delegateId,
      ...period(draft.from, draft.to),
    };
    const planned = ruleKinds(candidates.people, draft.delegateId, kinds);
    for (const [index, workflowType] of planned.entries()) {
      const saved = await mutation.save(
        '/v1/workflows/delegations',
        { ...body, workflowType },
        WorkflowDelegationRuleSchema,
      );
      if (!saved) {
        setKinds(kindsLeft(planned, index, kinds));
        await reload();
        return;
      }
    }
    setDraft(EMPTY);
    await reload();
  }

  return (
    <SectionCard>
      <h2>{t('add')}</h2>
      <form className="cq-native-form" onSubmit={(event) => void create(event)}>
        <fieldset disabled={mutation.loading}>
          {ownerId ? null : (
            <PersonPicker
              label={t('who')}
              value={chosenOwner}
              required
              onChange={(id) => {
                setChosenOwner(id);
                change({ delegateId: '' });
              }}
            />
          )}
          <div className="cq-grid-2">
            <FormField label={t('from')} required>
              <input
                type="date"
                required
                min={berlinToday()}
                value={draft.from}
                onChange={(event) => change({ from: event.target.value })}
              />
            </FormField>
            <FormField label={t('to')} hint={t('toHint')} required>
              <input
                type="date"
                required
                min={draft.from || berlinToday()}
                value={draft.to}
                onChange={(event) => change({ to: event.target.value })}
              />
            </FormField>
          </div>
          <KindChoice
            kinds={kinds}
            onChange={(next) => {
              setKinds(next);
              change({ delegateId: '' });
            }}
          />
          <DelegateChoice
            delegatorId={delegatorId}
            candidates={candidates}
            kinds={kinds}
            value={draft.delegateId}
            onChange={(delegateId) => change({ delegateId })}
          />
          <button type="submit">{t('create')}</button>
        </fieldset>
      </form>
      <StatusBanner error={mutation.error} message={mutation.message ? t('created') : null} />
    </SectionCard>
  );
}
