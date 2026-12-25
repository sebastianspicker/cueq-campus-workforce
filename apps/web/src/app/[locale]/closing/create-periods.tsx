'use client';

/** Opens a month for closing: for the units of the month before, one unit, or the whole university. */
import { useState } from 'react';
import {
  ClosingPeriodListSchema,
  ClosingPeriodReferenceSchema,
  type ClosingPeriod,
} from '@cueq/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { StatusBanner } from '../../../components/StatusBanner';
import { useApiContext } from '../../../platform/http/api-context';
import { OrganizationPicker } from '../../../shared/native-hr/organization-picker';
import { useNativeResource } from '../../../shared/native-hr/use-native-resource';
import { formatMonth } from '../../../shared/time/format';

type Extent = 'asBefore' | 'unit' | 'university';

export function monthBefore(month: string): string {
  const [year = 0, number = 1] = month.split('-').map(Number);
  return new Date(Date.UTC(year, number - 2, 1)).toISOString().slice(0, 7);
}

/** Units that had a month before and have none now. */
export function missingUnits(before: ClosingPeriod[], existing: ClosingPeriod[]): string[] {
  const present = new Set(existing.map(({ organizationUnitId }) => organizationUnitId));
  return before.flatMap(({ organizationUnitId }) =>
    organizationUnitId && !present.has(organizationUnitId) ? [organizationUnitId] : [],
  );
}

export function CreatePeriods({
  month,
  existing,
  onDone,
}: {
  month: string;
  existing: ClosingPeriod[];
  onDone: (text: string) => Promise<unknown>;
}) {
  const t = useTranslations('pages.closing');
  const locale = useLocale();
  const { apiRequest } = useApiContext();
  const previous = monthBefore(month);
  const before = useNativeResource(
    `/v1/closing-periods?from=${previous}&to=${previous}`,
    ClosingPeriodListSchema,
  );
  const [asking, setAsking] = useState(false);
  const [chosen, setChosen] = useState<Extent | null>(null);
  const [unitId, setUnitId] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One period for the whole university leaves no room for others in the same month.
  if (existing.some(({ organizationUnitId }) => !organizationUnitId)) return null;

  const missing = missingUnits(before.data ?? [], existing);
  const extents: Extent[] = [
    ...(missing.length ? (['asBefore'] as const) : []),
    'unit',
    ...(existing.length ? [] : (['university'] as const)),
  ];
  const extent = chosen ?? extents[0] ?? 'unit';

  async function create() {
    const units = extent === 'asBefore' ? missing : extent === 'unit' ? [unitId] : [undefined];
    let created = 0;
    setLoading(true);
    setError(null);
    try {
      // One after the other: the API lets only one writer at a time create periods of a month.
      for (const organizationUnitId of units) {
        await apiRequest('/v1/closing-periods', ClosingPeriodReferenceSchema, {
          method: 'POST',
          body: JSON.stringify({ month, organizationUnitId }),
        });
        created += 1;
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('requestFailed'));
    }
    setLoading(false);
    if (created) await onDone(t('created', { count: created }));
  }

  return (
    <>
      <StatusBanner error={error} />
      <button
        type="button"
        className={existing.length ? 'cq-btn-secondary' : undefined}
        disabled={loading}
        onClick={() => setAsking(true)}
      >
        {t(loading ? 'creating' : existing.length ? 'createMore' : 'create')}
      </button>
      {asking ? (
        <ConfirmDialog
          title={t('createTitle', { month: formatMonth(month, locale) })}
          confirmLabel={t('create')}
          onClose={() => setAsking(false)}
          onConfirm={create}
        >
          <p>{t('createText')}</p>
          <fieldset className="cq-choices">
            <legend>{t('createFor')}</legend>
            {extents.map((option) => (
              <label key={option} className="cq-checkbox-field">
                <input
                  type="radio"
                  name="extent"
                  checked={option === extent}
                  onChange={() => setChosen(option)}
                />
                {t(`extent.${option}`, {
                  count: missing.length,
                  month: formatMonth(previous, locale),
                })}
              </label>
            ))}
          </fieldset>
          {extent === 'unit' ? (
            <OrganizationPicker required value={unitId} onChange={setUnitId} />
          ) : null}
        </ConfirmDialog>
      ) : null}
    </>
  );
}
