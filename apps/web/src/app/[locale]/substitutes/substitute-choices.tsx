'use client';

import { useTranslations } from 'next-intl';
import type { WorkflowType } from '@cueq/contracts';
import { FormField } from '../../../components/FormField';
import { KINDS, offeredPeople, ruleKinds, type Candidates } from './substitute-logic';

export function KindChoice({
  kinds,
  onChange,
}: {
  kinds: WorkflowType[] | null;
  onChange: (kinds: WorkflowType[] | null) => void;
}) {
  const t = useTranslations('pages.substitutes');
  return (
    <fieldset>
      <legend>{t('scope')}</legend>
      {[null, []].map((option, index) => (
        <label key={index} className="cq-checkbox-field">
          <input
            type="radio"
            name="scope"
            checked={(kinds === null) === (option === null)}
            onChange={() => onChange(option)}
          />
          {t(option === null ? 'scopeAll' : 'scopeChosen')}
        </label>
      ))}
      {kinds
        ? KINDS.map((kind) => (
            <label key={kind} className="cq-checkbox-field">
              <input
                type="checkbox"
                checked={kinds.includes(kind)}
                // One ticked box satisfies the group.
                required={!kinds.length}
                onChange={(event) =>
                  onChange(
                    KINDS.filter((other) =>
                      other === kind ? event.target.checked : kinds.includes(other),
                    ),
                  )
                }
              />
              {t(`kind.${kind}`)}
            </label>
          ))
        : null}
    </fieldset>
  );
}

export function DelegateChoice({
  delegatorId,
  candidates,
  kinds,
  value,
  onChange,
}: {
  delegatorId: string;
  candidates: { people: Candidates | null; failed: boolean; reload: () => void };
  kinds: WorkflowType[] | null;
  value: string;
  onChange: (value: string) => void;
}) {
  const t = useTranslations('pages.substitutes');
  if (!delegatorId) return <p>{t('chooseDelegator')}</p>;
  if (kinds?.length === 0) return <p>{t('chooseKind')}</p>;
  if (candidates.failed)
    return (
      <div role="alert">
        <p>{t('peopleFailed')}</p>
        <button type="button" className="cq-btn-secondary" onClick={candidates.reload}>
          {t('retry')}
        </button>
      </div>
    );
  if (!candidates.people) return <p role="status">{t('loadingPeople')}</p>;
  const people = offeredPeople(candidates.people, kinds);
  if (!people.length) return <p>{t('noCandidates')}</p>;
  // Empty when a single rule covers everything.
  const covered =
    value && !kinds ? ruleKinds(candidates.people, value, null).flatMap((kind) => kind ?? []) : [];
  return (
    <>
      <FormField label={t('delegate')} required>
        <select required value={value} onChange={(event) => onChange(event.target.value)}>
          <option value="">{t('choose')}</option>
          {people.map((person) => (
            <option key={person.id} value={person.id}>
              {person.name}
            </option>
          ))}
        </select>
      </FormField>
      {covered.length ? (
        <p role="status">
          {t('covers', { kinds: covered.map((kind) => t(`kind.${kind}`)).join(', ') })}{' '}
          {covered.length < KINDS.length ? t('coversRest') : null}
        </p>
      ) : null}
    </>
  );
}
