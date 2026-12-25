'use client';

/** What this month needs next, and everything else that may be done to it. */
import { useState } from 'react';
import {
  ClosingExportResponseSchema,
  ClosingPeriodMutationResponseSchema,
  ClosingPeriodReferenceSchema,
  PrepareTimeAccountsResultSchema,
  WorkflowInstanceSchema,
  type ClosingPeriod,
} from '@cueq/contracts';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import type { ApiResponseSchema } from '../../../platform/http/api-client';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { FormField } from '../../../components/FormField';
import { StatusBanner } from '../../../components/StatusBanner';
import { useNativeMutation } from '../../../shared/native-hr/use-native-resource';
import { formatDateTime, formatMonth } from '../../../shared/time/format';
import {
  FORMATS,
  nextStep,
  openCorrection,
  openFormats,
  sideActions,
  type NextStep,
  type SideAction,
  type Viewer,
} from './closing-state';
import { unitName } from './unit-table';

type MainAction = 'startReview' | 'sign' | 'signInstead' | 'approve' | 'export';
type Action = MainAction | SideAction;

const MAIN: readonly NextStep[] = ['startReview', 'sign', 'signInstead', 'approve', 'export'];
const isMain = (step: NextStep): step is MainAction => MAIN.includes(step);

const REQUESTS = {
  startReview: ['start-review', ClosingPeriodMutationResponseSchema],
  startEarly: ['start-review', ClosingPeriodMutationResponseSchema],
  sign: ['lead-approve', ClosingPeriodMutationResponseSchema],
  signInstead: ['lead-approve', ClosingPeriodMutationResponseSchema],
  approve: ['approve', ClosingPeriodMutationResponseSchema],
  export: ['export', ClosingExportResponseSchema],
  otherFormat: ['export', ClosingExportResponseSchema],
  prepare: ['prepare-accounts', PrepareTimeAccountsResultSchema],
  reopen: ['reopen', ClosingPeriodMutationResponseSchema],
  withdraw: ['withdraw', ClosingPeriodReferenceSchema],
  requestCorrection: ['post-close-corrections', WorkflowInstanceSchema],
} as const satisfies Record<Action, readonly [string, ApiResponseSchema<unknown>]>;

/** Actions whose reason others will read later. */
const WITH_REASON: readonly Action[] = ['signInstead', 'reopen', 'requestCorrection'];

export function NextStepSection({
  period,
  viewer,
  hasErrors,
  checkFailed,
  onDone,
}: {
  period: ClosingPeriod;
  viewer: Viewer;
  hasErrors: boolean | null;
  checkFailed: boolean;
  onDone: (text: string) => Promise<unknown>;
}) {
  const t = useTranslations('pages.closing');
  const locale = useLocale();
  const mutation = useNativeMutation();
  const [asking, setAsking] = useState<Action | null>(null);
  const [format, setFormat] = useState<(typeof FORMATS)[number]>('CSV_V3');
  const step = nextStep(period, viewer, hasErrors);
  const exporting = asking === 'export' || asking === 'otherFormat';
  // The first file may have any format; a further one only one that is still missing.
  const formats = asking === 'otherFormat' ? openFormats(period) : FORMATS;
  const chosen = formats.includes(format) ? format : formats[0];
  const waiting = openCorrection(period);
  const names = {
    unit: unitName(t, period),
    month: formatMonth(period.periodStart.slice(0, 7), locale),
  };

  async function run(action: Action, reason: string) {
    const [path, schema] = REQUESTS[action];
    const body =
      action === 'export' || action === 'otherFormat'
        ? { format: chosen }
        : reason
          ? { reason }
          : {};
    let text = t(`done.${action}`);
    const result = await mutation.save<unknown>(
      `/v1/closing-periods/${period.id}/${path}`,
      body,
      schema,
    );
    if (result === undefined) return;
    if (action === 'prepare') {
      text = t(
        'prepared',
        PrepareTimeAccountsResultSchema.omit({ closingPeriodId: true }).parse(result),
      );
    }
    await onDone(text);
  }

  return (
    <section aria-labelledby="next-title">
      <h3 id="next-title">{t('nextTitle')}</h3>
      <p>
        {t(`next.${step === 'checking' && checkFailed ? 'checkFailed' : step}`, {
          ...names,
          at: period.reopenedAt ? formatDateTime(period.reopenedAt, locale) : '',
        })}
      </p>
      {step === 'correctionWaits' && waiting ? (
        <p>
          {t('correctionReason', { name: waiting.requesterName, reason: waiting.reason ?? '' })}{' '}
          <Link href={`/${locale}/approvals?request=${waiting.id}`}>{t('toRequest')}</Link>
        </p>
      ) : null}
      <div className="cq-inline-actions">
        {isMain(step) ? (
          <button type="button" disabled={mutation.loading} onClick={() => setAsking(step)}>
            {t(`action.${step}`)}
          </button>
        ) : null}
        {sideActions(period, viewer).map((action) => (
          <button
            key={action}
            type="button"
            className="cq-btn-secondary"
            disabled={mutation.loading}
            // Preparing accounts only recalculates them, so there is nothing to confirm.
            onClick={() => (action === 'prepare' ? void run(action, '') : setAsking(action))}
          >
            {t(`action.${action}`)}
          </button>
        ))}
      </div>
      <StatusBanner error={mutation.error} />
      {asking ? (
        <ConfirmDialog
          title={t(`ask.${asking}.title`, names)}
          confirmLabel={t(`action.${asking}`)}
          danger={asking === 'reopen' || asking === 'withdraw'}
          reason={
            WITH_REASON.includes(asking)
              ? { label: t('reason'), hint: t('reasonHint'), minLength: 10 }
              : undefined
          }
          onClose={() => setAsking(null)}
          onConfirm={(reason) => run(asking, reason)}
        >
          <p>{t(`ask.${asking}.text`, names)}</p>
          {exporting ? (
            <FormField label={t('format')}>
              <select
                value={chosen}
                onChange={(event) =>
                  setFormat(FORMATS.find((option) => option === event.target.value) ?? 'CSV_V3')
                }
              >
                {formats.map((option) => (
                  <option key={option} value={option}>
                    {t(`formats.${option}`)}
                  </option>
                ))}
              </select>
            </FormField>
          ) : null}
        </ConfirmDialog>
      ) : null}
    </section>
  );
}
