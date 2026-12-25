'use client';

import type { InputHTMLAttributes } from 'react';
import { useTranslations } from 'next-intl';
import { FormField } from '../../../components/FormField';
import type { GroupDraft } from './leave-group-draft';

type Props = { draft: GroupDraft; change: (part: Partial<GroupDraft>) => void };
type TextKey = {
  [K in keyof GroupDraft]: GroupDraft[K] extends string ? K : never;
}[keyof GroupDraft];

function Field({
  draft,
  change,
  name,
  hint,
  ...input
}: Props & { name: TextKey; hint?: boolean } & InputHTMLAttributes<HTMLInputElement>) {
  const t = useTranslations('pages.employment.group');
  return (
    <FormField label={t(name)} hint={hint ? t(`${name}Hint`) : undefined} required={input.required}>
      <input
        {...input}
        value={draft[name]}
        onChange={(event) => change({ [name]: event.target.value })}
      />
    </FormField>
  );
}

function Check({
  draft,
  change,
  name,
}: Props & { name: 'proRataOnEntry' | 'proRataOnExit' | 'carryOver' }) {
  const t = useTranslations('pages.employment.group');
  return (
    <label className="cq-checkbox-field">
      <input
        type="checkbox"
        checked={draft[name]}
        onChange={(event) => change({ [name]: event.target.checked })}
      />
      {t(name)}
    </label>
  );
}

function Choice({
  draft,
  change,
  name,
  options,
}: Props & { name: 'partTimeBasis' | 'carryOverPolicyAt'; options: string[] }) {
  const t = useTranslations('pages.employment.group');
  return (
    <FormField label={t(name)} required>
      <select
        required
        value={draft[name]}
        onChange={(event) => change({ [name]: event.target.value })}
      >
        <option value="">{t('choose')}</option>
        {options.map((option) => (
          <option key={option} value={option}>
            {t(`option.${option}`)}
          </option>
        ))}
      </select>
    </FormField>
  );
}

export function GroupFields(props: Props) {
  const t = useTranslations('pages.employment.group');
  return (
    <fieldset>
      <legend>{t('groupLegend')}</legend>
      <div className="cq-grid-2">
        <Field {...props} name="name" required maxLength={200} />
        <Field {...props} name="code" hint required maxLength={100} />
        <Field {...props} name="version" hint required type="number" min={1} step={1} />
        <Field {...props} name="description" />
        <Field {...props} name="effectiveFrom" required type="date" />
        <Field {...props} name="effectiveTo" hint type="date" min={props.draft.effectiveFrom} />
      </div>
    </fieldset>
  );
}

export function RuleFields(props: Props) {
  const t = useTranslations('pages.employment.group');
  const number = { required: true, type: 'number', min: 0 } as const;
  return (
    <fieldset>
      <legend>{t('ruleLegend')}</legend>
      <div className="cq-grid-2">
        <Field {...props} {...number} name="annualEntitlementDays" min={0.5} step="any" />
        <Field {...props} {...number} name="fullTimeWeeklyHours" min={0.01} step="any" />
        <Field {...props} {...number} name="workDaysPerWeek" min={1} max={7} step={1} />
        <Choice {...props} name="partTimeBasis" options={['WEEKLY_HOURS', 'WORKING_DAYS']} />
        <Choice {...props} name="carryOverPolicyAt" options={['YEAR_START', 'YEAR_END', 'AS_OF']} />
      </div>
      <Check {...props} name="proRataOnEntry" />
      <Check {...props} name="proRataOnExit" />
      <Check {...props} name="carryOver" />
      {props.draft.carryOver ? (
        <div className="cq-grid-3">
          <Field {...props} {...number} name="maxDays" step="any" />
          <Field {...props} {...number} name="forfeitureDay" min={1} max={31} step={1} />
          <Field {...props} {...number} name="forfeitureMonth" min={1} max={12} step={1} />
        </div>
      ) : null}
    </fieldset>
  );
}
