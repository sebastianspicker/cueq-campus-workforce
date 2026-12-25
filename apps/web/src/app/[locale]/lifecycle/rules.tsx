'use client';

import { useState } from 'react';
import {
  type LifecycleAutomationPageSchema,
  LifecycleAutomationSchema,
  type LifecycleTemplate,
} from '@cueq/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { StatusBanner } from '../../../components/StatusBanner';
import { ResourceSection } from '../../../shared/native-hr/resource-section';
import {
  type useNativeCollection,
  useNativeMutation,
} from '../../../shared/native-hr/use-native-resource';
import { formatDateTime, formatDay } from '../../../shared/time/format';
import { RuleForm } from './rule-form';

type TranslationFn = ReturnType<typeof useTranslations>;
type Rule = (typeof LifecycleAutomationPageSchema)['_output']['items'][number];

/** The list is loaded by the page, because retiring a template changes its rules too. */
export function Rules({
  t,
  templates,
  rules,
}: {
  t: TranslationFn;
  templates: LifecycleTemplate[];
  rules: ReturnType<typeof useNativeCollection<Rule>>;
}) {
  const mutation = useNativeMutation();
  const [switching, setSwitching] = useState<Rule | null>(null);
  return (
    <ResourceSection
      title={t('rules')}
      resource={rules}
      empty={!rules.data?.items.length && t('noRules')}
    >
      <StatusBanner error={mutation.error} message={mutation.message ? t('ruleSwitched') : null} />
      <ul className="cq-list-stack">
        {rules.data?.items.map((rule) => (
          <RuleItem key={rule.id} t={t} rule={rule} onSwitch={() => setSwitching(rule)} />
        ))}
      </ul>
      <RuleForm t={t} templates={templates} after={rules.load} />
      {switching ? (
        <ConfirmDialog
          title={t(switching.enabled ? 'switchOffTitle' : 'switchOnTitle', {
            name: switching.name,
          })}
          confirmLabel={t(switching.enabled ? 'switchOff' : 'switchOn')}
          onClose={() => setSwitching(null)}
          onConfirm={() =>
            mutation.send(
              `/v1/lifecycle/automation/${switching.id}`,
              { method: 'PATCH', body: JSON.stringify({ enabled: !switching.enabled }) },
              LifecycleAutomationSchema,
              () => rules.load(),
            )
          }
        >
          <p>{t(switching.enabled ? 'switchOffEffect' : 'switchOnEffect')}</p>
        </ConfirmDialog>
      ) : null}
    </ResourceSection>
  );
}

function scopeText(t: TranslationFn, { trigger, conditions }: Rule) {
  if (trigger === 'DATE') return t('scopeDateText');
  return conditions.scope === 'APPOINTMENT'
    ? t('scopeAppointmentText')
    : t('scopePersonText', { days: conditions.maxGapDays ?? 31 });
}

function RuleItem({ t, rule, onSwitch }: { t: TranslationFn; rule: Rule; onSwitch: () => void }) {
  const locale = useLocale();
  const tCodes = useTranslations('app.apiErrors.codes');
  const action = rule.enabled ? 'switchOff' : 'switchOn';
  const code = rule.lastFailureCode;
  return (
    <li className="cq-list-item">
      <h3>{rule.name}</h3>
      <p>
        {t('ruleStarts', {
          template: rule.templateTitle ?? '',
          unit: rule.organizationUnitName ?? '',
        })}
      </p>
      <p>
        {t(`triggers.${rule.trigger}`, {
          day: rule.triggerDate ? formatDay(rule.triggerDate, locale) : '',
        })}{' '}
        {t('offsetText', { days: rule.offsetDays })}
      </p>
      <p>{scopeText(t, rule)}</p>
      <p>{t(rule.enabled ? 'ruleOn' : 'ruleOff')}</p>
      {code ? (
        <p className="cq-notice">
          {t('lastFailure', {
            when: rule.lastFailedAt ? formatDateTime(rule.lastFailedAt, locale) : '',
            reason: tCodes.has(code) ? tCodes(code) : t('unknownFailure'),
          })}
        </p>
      ) : null}
      <button
        type="button"
        className="cq-btn-secondary cq-btn-sm"
        aria-label={t(`${action}Named`, { name: rule.name })}
        onClick={onSwitch}
      >
        {t(action)}
      </button>
    </li>
  );
}
