'use client';

import { useState } from 'react';
import { PolicyBundleSchema } from '@cueq/contracts';
import { useLocale, type useTranslations } from 'next-intl';
import { FormField } from '../../../components/FormField';
import { SectionCard } from '../../../components/SectionCard';
import { StatusBanner } from '../../../components/StatusBanner';
import { useNativeResource } from '../../../shared/native-hr/use-native-resource';
import { berlinToday } from '../../../shared/time/calendar-defaults';
import { formatDay } from '../../../shared/time/format';

/** The catalogue itself is English; a new version shows that text until it has its own here. */
function RuleText({
  t,
  rule,
}: {
  t: ReturnType<typeof useTranslations>;
  rule: { type: string; version: number; name: string; description: string };
}) {
  const key = `ruleTexts.${rule.type}_${rule.version}`;
  if (t.has(key)) return t(key);
  return (
    <span lang="en">
      {rule.name}: {rule.description}
    </span>
  );
}

/** Rules that come with the software and change only with a new version of it. */
export function RuleCatalogue({ t }: { t: ReturnType<typeof useTranslations> }) {
  const locale = useLocale();
  const [asOf, setAsOf] = useState(() => berlinToday());
  const { data, phase, error } = useNativeResource(`/v1/policies?asOf=${asOf}`, PolicyBundleSchema);
  return (
    <SectionCard>
      <h2>{t('catalogueTitle')}</h2>
      <p>{t('catalogueIntro')}</p>
      <div className="cq-grid-3">
        <FormField label={t('asOf')}>
          <input
            type="date"
            value={asOf}
            onChange={(event) => event.target.value && setAsOf(event.target.value)}
          />
        </FormField>
      </div>
      {phase === 'loading' ? <p role="status">{t('loading')}</p> : null}
      <StatusBanner error={error} />
      {data?.policies.length === 0 ? <p>{t('noRules')}</p> : null}
      {data?.policies.length ? (
        <div className="cq-table-scroll">
          <table className="cq-data-table">
            <thead>
              <tr>
                <th scope="col">{t('rule')}</th>
                <th scope="col">{t('source')}</th>
                <th scope="col">{t('version')}</th>
                <th scope="col">{t('validity')}</th>
              </tr>
            </thead>
            <tbody>
              {data.policies.map((rule) => (
                <tr key={rule.id}>
                  <th scope="row">{t(`rules.${rule.type}`)}</th>
                  <td>
                    <RuleText t={t} rule={rule} />
                  </td>
                  <td>{rule.version}</td>
                  <td>
                    {rule.effectiveTo
                      ? t('between', {
                          from: formatDay(rule.effectiveFrom, locale),
                          to: formatDay(rule.effectiveTo, locale),
                        })
                      : t('fromDay', { from: formatDay(rule.effectiveFrom, locale) })}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </SectionCard>
  );
}
