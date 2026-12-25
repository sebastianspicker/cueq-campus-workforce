'use client';

import { useState } from 'react';
import {
  CreateLifecycleAutomationSchema,
  EmploymentGroupPageSchema,
  LifecycleAutomationSchema,
  type LifecycleTemplate,
} from '@cueq/contracts';
import type { useTranslations } from 'next-intl';
import { FormField } from '../../../components/FormField';
import { StatusBanner } from '../../../components/StatusBanner';
import { ListPicker } from '../../../shared/native-hr/list-picker';
import { OrganizationPicker } from '../../../shared/native-hr/organization-picker';
import { useNativeMutation } from '../../../shared/native-hr/use-native-resource';
import { emptyRule, ruleBody, type RuleDraft } from './rule-draft';

type TranslationFn = ReturnType<typeof useTranslations>;

export function RuleForm({
  t,
  templates,
  after,
}: {
  t: TranslationFn;
  templates: LifecycleTemplate[];
  after: () => Promise<unknown>;
}) {
  const mutation = useNativeMutation();
  const [draft, setDraft] = useState(emptyRule);
  const set = (values: Partial<RuleDraft>) => setDraft((old) => ({ ...old, ...values }));
  const complete = draft.templateId && draft.organizationUnitId;
  return (
    <details>
      <summary>{t('newRule')}</summary>
      <form
        className="cq-form-stack"
        onSubmit={(event) => {
          event.preventDefault();
          const body = CreateLifecycleAutomationSchema.safeParse(ruleBody(draft));
          if (body.success)
            void mutation.save(
              '/v1/lifecycle/automation',
              body.data,
              LifecycleAutomationSchema,
              async () => {
                setDraft(emptyRule);
                await after();
              },
            );
        }}
      >
        <div className="cq-grid-2">
          <FormField label={t('ruleName')} required>
            <input
              required
              maxLength={200}
              value={draft.name}
              onChange={(event) => set({ name: event.target.value })}
            />
          </FormField>
          <FormField label={t('template')} hint={t('activeOnly')} required>
            <select
              required
              value={draft.templateId}
              onChange={(event) => set({ templateId: event.target.value })}
            >
              <option value="">{t('choose')}</option>
              {templates.map((template) => (
                <option key={template.id} value={template.id}>
                  {t('templateName', { title: template.title, version: template.version })}
                </option>
              ))}
            </select>
          </FormField>
          <OrganizationPicker
            label={t('unit')}
            required
            value={draft.organizationUnitId}
            onChange={(organizationUnitId) => set({ organizationUnitId })}
          />
          <TriggerFields t={t} draft={draft} set={set} />
          <ListPicker
            label={t('onlyGroup')}
            emptyLabel={t('everyGroup')}
            path="/v1/employment/groups"
            schema={EmploymentGroupPageSchema}
            nameOf={(group) => `${group.name} (${group.version})`}
            value={draft.employmentGroupId}
            onChange={(employmentGroupId) => set({ employmentGroupId })}
          />
          <FormField label={t('onlySource')} hint={t('onlySourceHint')}>
            <input
              maxLength={100}
              value={draft.sourceSystem}
              onChange={(event) => set({ sourceSystem: event.target.value })}
            />
          </FormField>
        </div>
        <button type="submit" disabled={mutation.loading || !complete}>
          {t('createRule')}
        </button>
      </form>
      <StatusBanner error={mutation.error} message={mutation.message ? t('ruleCreated') : null} />
    </details>
  );
}

function TriggerFields({
  t,
  draft,
  set,
}: {
  t: TranslationFn;
  draft: RuleDraft;
  set: (values: Partial<RuleDraft>) => void;
}) {
  return (
    <>
      <FormField label={t('trigger')} required>
        <select
          required
          value={draft.trigger}
          onChange={(event) => set({ trigger: event.target.value as RuleDraft['trigger'] })}
        >
          <option value="">{t('choose')}</option>
          <option value="APPOINTMENT_START">{t('triggerStart')}</option>
          <option value="APPOINTMENT_END">{t('triggerEnd')}</option>
          <option value="DATE">{t('triggerDate')}</option>
        </select>
      </FormField>
      {draft.trigger === 'DATE' ? (
        <FormField label={t('date')} hint={t('dateHint')} required>
          <input
            type="date"
            required
            value={draft.triggerDate}
            onChange={(event) => set({ triggerDate: event.target.value })}
          />
        </FormField>
      ) : null}
      <FormField label={t('offset')} hint={t('dueOffsetHint')} required>
        <input
          type="number"
          required
          min={-365}
          max={365}
          step={1}
          value={draft.offsetDays}
          onChange={(event) => set({ offsetDays: event.target.value })}
        />
      </FormField>
      {draft.trigger === 'DATE' ? null : <ScopeFields t={t} draft={draft} set={set} />}
    </>
  );
}

function ScopeFields({
  t,
  draft,
  set,
}: {
  t: TranslationFn;
  draft: RuleDraft;
  set: (values: Partial<RuleDraft>) => void;
}) {
  return (
    <>
      <FormField label={t('scope')} required>
        <select
          value={draft.scope}
          onChange={(event) => set({ scope: event.target.value as RuleDraft['scope'] })}
        >
          <option value="PERSON">{t('scopePerson')}</option>
          <option value="APPOINTMENT">{t('scopeAppointment')}</option>
        </select>
      </FormField>
      {draft.scope === 'PERSON' ? (
        <FormField label={t('gap')} hint={t('gapHint')}>
          <input
            type="number"
            min={0}
            max={365}
            step={1}
            value={draft.maxGapDays}
            onChange={(event) => set({ maxGapDays: event.target.value })}
          />
        </FormField>
      ) : null}
    </>
  );
}
