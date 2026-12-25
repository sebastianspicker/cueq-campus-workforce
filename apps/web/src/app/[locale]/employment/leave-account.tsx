'use client';

/** The leave account of one appointment for HR: how it adds up, and corrections to it. */
import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { LeaveAdjustmentSchema, LeaveBalanceSchema, type LeaveAdjustment } from '@cueq/contracts';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { FormField } from '../../../components/FormField';
import { StatusBanner } from '../../../components/StatusBanner';
import { NativePanel } from '../../../shared/native-hr/native-panels';
import {
  useNativeMutation,
  useNativeResource,
} from '../../../shared/native-hr/use-native-resource';
import { berlinMonth } from '../../../shared/time/calendar-defaults';
import { formatDay, formatNumber } from '../../../shared/time/format';
import { LeaveSum, signedDays } from '../leave/leave-balance';

const AdjustmentsSchema = LeaveAdjustmentSchema.array();

/** The dialog asks for the direction in words, so nobody has to type a minus sign. */
export function adjustmentDays(direction: 'add' | 'remove', days: string): number {
  return direction === 'add' ? Number(days) : -Number(days);
}

export function LeaveAccount({
  assignmentId,
  personId,
  manage,
}: {
  assignmentId: string;
  personId: string;
  /** Nobody corrects the own account. */
  manage: boolean;
}) {
  const t = useTranslations('pages.employment');
  const thisYear = Number(berlinMonth().slice(0, 4));
  const [year, setYear] = useState(thisYear);
  const query = new URLSearchParams({ personId, assignmentId, year: String(year) });
  const balance = useNativeResource(`/v1/leave-balance?${query}`, LeaveBalanceSchema);
  const adjustments = useNativeResource(`/v1/leave-adjustments?${query}`, AdjustmentsSchema);
  return (
    <NativePanel
      title="leaveAccount"
      phase={balance.phase}
      refreshing={balance.refreshing}
      error={balance.error ?? adjustments.error}
      reload={balance.load}
    >
      <FormField label={t('leaveYear')}>
        <select value={year} onChange={(event) => setYear(Number(event.target.value))}>
          {[thisYear - 1, thisYear, thisYear + 1].map((option) => (
            <option key={option}>{option}</option>
          ))}
        </select>
      </FormField>
      {balance.data ? <LeaveSum balance={balance.data} /> : null}
      <AdjustmentTable rows={adjustments.data ?? []} />
      {manage ? (
        <Adjust
          key={year}
          target={{ personId, assignmentId, year }}
          after={() => Promise.all([balance.load(), adjustments.load()])}
        />
      ) : null}
    </NativePanel>
  );
}

export function AdjustmentTable({ rows }: { rows: LeaveAdjustment[] }) {
  const t = useTranslations('pages.employment');
  const common = useTranslations('pages.nativeHr');
  const locale = useLocale();
  if (!rows.length) return null;
  return (
    <div className="cq-table-scroll">
      <table className="cq-data-table">
        <caption>{t('adjustments')}</caption>
        <thead>
          <tr>
            <th scope="col">{t('adjustedOn')}</th>
            <th scope="col">{t('adjustedDays')}</th>
            <th scope="col">{common('fields.reason')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              <th scope="row">{formatDay(row.createdAt, locale)}</th>
              <td>{signedDays(row.deltaDays, locale)}</td>
              <td>{row.reason}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Adjust({
  target,
  after,
}: {
  target: { personId: string; assignmentId: string; year: number };
  after: () => Promise<unknown>;
}) {
  const t = useTranslations('pages.employment');
  const common = useTranslations('pages.nativeHr');
  const locale = useLocale();
  const mutation = useNativeMutation();
  const [open, setOpen] = useState(false);
  const [direction, setDirection] = useState<'add' | 'remove'>('add');
  const [days, setDays] = useState('');
  return (
    <div>
      <button type="button" className="cq-btn-secondary" onClick={() => setOpen(true)}>
        {t('adjust')}
      </button>
      <StatusBanner error={mutation.error} message={mutation.message ? t('adjusted') : null} />
      {open ? (
        <ConfirmDialog
          title={t('adjustTitle', { year: target.year })}
          confirmLabel={t('adjust')}
          reason={{ label: common('fields.reason'), minLength: 1, hint: t('adjustReasonHint') }}
          onClose={() => setOpen(false)}
          onConfirm={async (reason) => {
            const deltaDays = adjustmentDays(direction, days);
            const saved = await mutation.save(
              '/v1/leave-adjustments',
              { ...target, deltaDays, reason },
              LeaveAdjustmentSchema,
              after,
            );
            if (saved) setDays('');
          }}
        >
          <p>{t('adjustEffect')}</p>
          <fieldset className="cq-choices">
            <legend>{t('adjustDirection')}</legend>
            {(['add', 'remove'] as const).map((option) => (
              <label key={option}>
                <input
                  type="radio"
                  name="direction"
                  checked={direction === option}
                  onChange={() => setDirection(option)}
                />
                {t(`adjustOption.${option}`)}
              </label>
            ))}
          </fieldset>
          <FormField
            label={t('adjustedDays')}
            hint={t('adjustDaysHint', { half: formatNumber(0.5, locale) })}
            required
          >
            <input
              type="number"
              required
              min={0.01}
              max={366}
              step={0.01}
              value={days}
              onChange={(event) => setDays(event.target.value)}
            />
          </FormField>
        </ConfirmDialog>
      ) : null}
    </div>
  );
}
