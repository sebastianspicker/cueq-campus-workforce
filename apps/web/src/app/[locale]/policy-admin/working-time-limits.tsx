'use client';

import { useState, type FormEvent } from 'react';
import {
  REGULAR_DAILY_MAX_MINUTES,
  REGULAR_MIN_REST_MINUTES,
  TimeThresholdsResultSchema,
  type TimeThresholdsResult,
} from '@cueq/contracts';
import { useLocale, type useTranslations } from 'next-intl';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { FormField } from '../../../components/FormField';
import { SectionCard } from '../../../components/SectionCard';
import { StatusBanner } from '../../../components/StatusBanner';
import {
  useNativeMutation,
  useNativeResource,
} from '../../../shared/native-hr/use-native-resource';
import { berlinMonth } from '../../../shared/time/calendar-defaults';
import { formatMonth, formatNumber } from '../../../shared/time/format';
import { MonthField } from '../../../shared/time/month-field';

type TranslationFn = ReturnType<typeof useTranslations>;
type Limits = Pick<TimeThresholdsResult, 'dailyMaxMinutes' | 'minRestMinutes'>;

const PATH = '/v1/time-thresholds';

export function needsLegalBasis({ dailyMaxMinutes, minRestMinutes }: Limits): boolean {
  return dailyMaxMinutes > REGULAR_DAILY_MAX_MINUTES || minRestMinutes < REGULAR_MIN_REST_MINUTES;
}

/** What applies in a month if nothing is changed; the versions are sorted newest first. */
export function limitsIn(month: string, overview: TimeThresholdsResult): Limits {
  return overview.versions.find((version) => version.activeFrom.slice(0, 7) <= month) ?? overview;
}

/** The limits closing checks people against, and the form that changes them from a month on. */
export function WorkingTimeLimits({ t }: { t: TranslationFn }) {
  const locale = useLocale();
  const { data, phase, error, load } = useNativeResource(PATH, TimeThresholdsResultSchema);
  const mutation = useNativeMutation();
  return (
    <SectionCard>
      <h2>{t('limitsTitle')}</h2>
      {phase === 'loading' ? <p role="status">{t('loading')}</p> : null}
      <StatusBanner error={error ?? mutation.error} message={mutation.message} />
      {data ? (
        <>
          <p className="cq-lead">
            {t('limitsToday', {
              max: formatNumber(data.dailyMaxMinutes / 60, locale),
              rest: formatNumber(data.minRestMinutes / 60, locale),
            })}
          </p>
          {data.versions.length ? (
            <div className="cq-table-scroll">
              <table className="cq-data-table">
                <thead>
                  <tr>
                    <th scope="col">{t('appliesFrom')}</th>
                    <th scope="col">{t('appliesUntil')}</th>
                    <th scope="col">{t('dailyMax')}</th>
                    <th scope="col">{t('minRest')}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.versions.map((version) => (
                    <tr key={version.id}>
                      <td>
                        {Date.parse(version.activeFrom) === 0
                          ? t('sinceStart')
                          : formatMonth(version.activeFrom, locale)}
                      </td>
                      <td>
                        {version.activeTo
                          ? t('beforeMonth', { month: formatMonth(version.activeTo, locale) })
                          : t('openEnd')}
                      </td>
                      <td>{t('hourCount', { count: version.dailyMaxMinutes / 60 })}</td>
                      <td>{t('hourCount', { count: version.minRestMinutes / 60 })}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
          <LimitsForm
            key={data.latestVersionId}
            t={t}
            current={data}
            saving={mutation.loading}
            onSave={(body) =>
              mutation.send(
                PATH,
                { method: 'PUT', body: JSON.stringify(body) },
                TimeThresholdsResultSchema,
                () => load(),
              )
            }
          />
        </>
      ) : null}
    </SectionCard>
  );
}

function LimitsForm({
  t,
  current,
  saving,
  onSave,
}: {
  t: TranslationFn;
  current: TimeThresholdsResult;
  saving: boolean;
  onSave: (body: unknown) => unknown;
}) {
  const locale = useLocale();
  const [maxHours, setMaxHours] = useState(String(current.dailyMaxMinutes / 60));
  const [restHours, setRestHours] = useState(String(current.minRestMinutes / 60));
  const [month, setMonth] = useState(() => berlinMonth(new Date(), 1));
  const [basis, setBasis] = useState('');
  const [asking, setAsking] = useState(false);
  const next: Limits = {
    dailyMaxMinutes: Math.round(Number(maxHours) * 60),
    minRestMinutes: Math.round(Number(restHours) * 60),
  };
  const before = limitsIn(month, current);
  const changes = (
    [
      ['dailyMaxChange', before.dailyMaxMinutes, next.dailyMaxMinutes],
      ['minRestChange', before.minRestMinutes, next.minRestMinutes],
    ] as const
  ).filter(([, old, changed]) => old !== changed);
  const exception = needsLegalBasis(next);

  function submit(event: FormEvent) {
    event.preventDefault();
    setAsking(true);
  }

  return (
    <form className="cq-form-stack cq-space-top-lg" onSubmit={submit}>
      <h3>{t('changeLimits')}</h3>
      <div className="cq-grid-3">
        <FormField label={t('dailyMaxHours')} required>
          <input
            type="number"
            required
            min={8}
            max={12}
            step={0.25}
            value={maxHours}
            onChange={(event) => setMaxHours(event.target.value)}
          />
        </FormField>
        <FormField label={t('minRestHours')} required>
          <input
            type="number"
            required
            min={9}
            max={24}
            step={0.25}
            value={restHours}
            onChange={(event) => setRestHours(event.target.value)}
          />
        </FormField>
        <MonthField label={t('appliesFrom')} value={month} onChange={setMonth} />
      </div>
      {exception ? (
        <FormField label={t('legalBasis')} hint={t('legalBasisHint')} required>
          <textarea
            required
            rows={2}
            minLength={10}
            maxLength={1000}
            value={basis}
            onChange={(event) => setBasis(event.target.value)}
          />
        </FormField>
      ) : null}
      <button type="submit" disabled={saving || changes.length === 0}>
        {saving ? t('saving') : t('checkChange')}
      </button>
      {asking ? (
        <ConfirmDialog
          title={t('confirmLimits', { month: formatMonth(month, locale) })}
          confirmLabel={t('saveLimits')}
          onClose={() => setAsking(false)}
          onConfirm={() =>
            onSave({
              ...next,
              effectiveFrom: month,
              expectedVersionId: current.latestVersionId,
              ...(exception ? { exceptionBasis: basis.trim() } : {}),
            })
          }
        >
          <ul>
            {changes.map(([text, old, changed]) => (
              <li key={text}>
                {t(text, {
                  before: formatNumber(old / 60, locale),
                  after: formatNumber(changed / 60, locale),
                })}
              </li>
            ))}
          </ul>
          <p>{t('limitsEffect')}</p>
        </ConfirmDialog>
      ) : null}
    </form>
  );
}
