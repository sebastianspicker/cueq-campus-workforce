/** What a rule test found: hours, broken rules in sentences, and surcharges. */
import type { useTranslations } from 'next-intl';
import type { TimeRuleEvaluationResponse } from '@cueq/contracts';
import { formatHours, formatPercent } from '../../../shared/time/format';
import { outcomeSentence } from './rule-request';

type Translate = ReturnType<typeof useTranslations<'pages.timeEngine'>>;

interface RuleResultProps {
  result: TimeRuleEvaluationResponse;
  t: Translate;
  locale: string;
}

export function RuleResult({ result, t, locale }: RuleResultProps) {
  const sentence = (item: TimeRuleEvaluationResponse['warnings'][number]) => {
    const known = outcomeSentence(item, locale);
    return known ? t(`outcomes.${known.key}`, known.values) : item.message;
  };
  const lists = [
    { title: t('violations'), items: result.violations, tone: 'cq-severity-error' },
    { title: t('warnings'), items: result.warnings, tone: 'cq-severity-warning' },
  ].filter(({ items }) => items.length > 0);

  return (
    <section aria-labelledby="result-title" aria-live="polite">
      <h2 id="result-title">{t('resultTitle')}</h2>
      <p>
        {t('hours', {
          actual: formatHours(result.actualHours),
          delta: formatHours(result.deltaHours, true),
        })}
      </p>
      {lists.length ? null : <p>{t('noFindings')}</p>}
      {lists.map(({ title, items, tone }) => (
        <div key={title}>
          <h3>{title}</h3>
          <ul className="cq-list-stack">
            {items.map((item, index) => (
              <li key={`${item.code}-${index}`} className={tone}>
                {sentence(item)}
              </li>
            ))}
          </ul>
        </div>
      ))}
      {result.surchargeMinutes.length ? (
        <>
          <h3 id="surcharge-title">{t('surcharge')}</h3>
          <div className="cq-table-scroll">
            <table className="cq-data-table" aria-labelledby="surcharge-title">
              <thead>
                <tr>
                  <th scope="col">{t('surchargeCategory')}</th>
                  <th scope="col">{t('surchargeHours')}</th>
                  <th scope="col">{t('surchargeRate')}</th>
                </tr>
              </thead>
              <tbody>
                {result.surchargeMinutes.map((line) => (
                  <tr key={`${line.category}-${line.ratePercent}`}>
                    <th scope="row">{t(`surchargeCategories.${line.category}`)}</th>
                    <td>{formatHours(line.minutes / 60)}</td>
                    <td>{formatPercent(line.ratePercent / 100, locale)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
    </section>
  );
}
