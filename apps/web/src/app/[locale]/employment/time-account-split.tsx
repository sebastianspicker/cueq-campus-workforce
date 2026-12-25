'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { SplitTimeAccountResultSchema, type TimeAccount } from '@cueq/contracts';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { FormField } from '../../../components/FormField';
import { StatusBanner } from '../../../components/StatusBanner';
import { DetailHeading } from '../../../shared/native-hr/detail-heading';
import { useNativeMutation } from '../../../shared/native-hr/use-native-resource';
import { formatDayRange, formatHours } from '../../../shared/time/format';
import { AccountTable } from './account-table';
import {
  accountDays,
  addSegment,
  emptySplit,
  hourFields,
  remaining,
  removeSegment,
  splitAccountPayload,
  type SplitDraft,
  type SplitProblem,
} from './time-account-draft';

type Body = NonNullable<ReturnType<typeof splitAccountPayload>['body']>;

function Segment({
  draft,
  index,
  onChange,
}: {
  draft: SplitDraft;
  index: number;
  onChange: (draft: SplitDraft) => void;
}) {
  const t = useTranslations('pages.employment');
  const fields = useTranslations('pages.nativeHr');
  return (
    <fieldset className="cq-list-item">
      <legend>{t('segment', { number: index + 1 })}</legend>
      <div className="cq-grid-2">
        {index > 0 ? (
          <FormField label={t('cutDay')} required>
            <input
              type="date"
              required
              value={draft.cuts[index - 1] ?? ''}
              onChange={(event) =>
                onChange({
                  ...draft,
                  cuts: draft.cuts.map((cut, i) => (i === index - 1 ? event.target.value : cut)),
                })
              }
            />
          </FormField>
        ) : null}
        {hourFields.map((key) => (
          <FormField key={key} label={fields(`fields.${key}`)} required>
            <input
              type="number"
              step="0.01"
              min="0"
              required
              value={draft.segments[index]?.[key] ?? ''}
              onChange={(event) =>
                onChange({
                  ...draft,
                  segments: draft.segments.map((segment, i) =>
                    i === index ? { ...segment, [key]: event.target.value } : segment,
                  ),
                })
              }
            />
          </FormField>
        ))}
      </div>
    </fieldset>
  );
}

export function TimeAccountSplit({
  account,
  after,
}: {
  account: TimeAccount;
  after: () => Promise<unknown>;
}) {
  const t = useTranslations('pages.employment');
  const common = useTranslations('pages.nativeHr');
  const locale = useLocale();
  const [draft, setDraft] = useState(emptySplit);
  const [problem, setProblem] = useState<SplitProblem | null>(null);
  const [confirm, setConfirm] = useState<Body | null>(null);
  const mutation = useNativeMutation();
  const { first, last } = accountDays(account);
  const period = formatDayRange(first, last, locale);
  const left = remaining(account, draft.segments);
  return (
    <div>
      <DetailHeading>{t('splitOf', { period })}</DetailHeading>
      <p>{t('splitHint')}</p>
      <form
        className="cq-native-form"
        onSubmit={(event) => {
          event.preventDefault();
          const result = splitAccountPayload(account, draft);
          setProblem(result.problem ?? null);
          setConfirm(result.body ?? null);
        }}
      >
        <fieldset disabled={mutation.loading}>
          {draft.segments.map((_segment, index) => (
            <Segment key={index} draft={draft} index={index} onChange={setDraft} />
          ))}
          <p role="status">
            {t('remaining', {
              target: formatHours(left.targetHours),
              actual: formatHours(left.actualHours),
              overtime: formatHours(left.overtimeHours),
            })}
          </p>
          <div className="cq-inline-actions">
            <button type="button" className="cq-btn-secondary" onClick={() => setDraft(addSegment)}>
              {t('addSegment')}
            </button>
            {draft.segments.length > 2 ? (
              <button
                type="button"
                className="cq-btn-secondary"
                onClick={() => setDraft(removeSegment)}
              >
                {t('removeSegment')}
              </button>
            ) : null}
          </div>
          <FormField label={common('fields.reason')} hint={t('reasonHint')} required>
            <textarea
              required
              minLength={10}
              maxLength={1000}
              rows={3}
              value={draft.reason}
              onChange={(event) => setDraft({ ...draft, reason: event.target.value })}
            />
          </FormField>
          <button type="submit">{t('split')}</button>
        </fieldset>
      </form>
      <StatusBanner
        message={mutation.message ? t('splitDone') : null}
        error={problem ? t(`problem.${problem}`) : mutation.error}
      />
      {confirm ? (
        <ConfirmDialog
          title={t('splitConfirm', { period })}
          confirmLabel={t('split')}
          danger
          onClose={() => setConfirm(null)}
          onConfirm={() =>
            mutation.save(
              `/v1/time-accounts/${account.id}/split`,
              confirm,
              SplitTimeAccountResultSchema,
              after,
            )
          }
        >
          <p>{t('splitEffect')}</p>
          <h3>{t('before')}</h3>
          <AccountTable rows={[account]} />
          <h3>{t('after')}</h3>
          <AccountTable rows={confirm.segments} />
        </ConfirmDialog>
      ) : null}
    </div>
  );
}
