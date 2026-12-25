'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { TimeAccountPageSchema, TimeAccountSchema, type TimeAccount } from '@cueq/contracts';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { StatusBanner } from '../../../components/StatusBanner';
import { NativePanel } from '../../../shared/native-hr/native-panels';
import {
  useNativeCollection,
  useNativeMutation,
} from '../../../shared/native-hr/use-native-resource';
import { formatDayRange } from '../../../shared/time/format';
import { AccountTable } from './account-table';
import { accountDays } from './time-account-draft';
import { TimeAccountSplit } from './time-account-split';

/** The time accounts of one appointment; HR may split them or have them prepared again. */
export function TimeAccounts({
  assignmentId,
  personId,
  manage,
}: {
  assignmentId: string;
  personId: string;
  manage: boolean;
}) {
  const t = useTranslations('pages.employment');
  const common = useTranslations('pages.nativeHr');
  const locale = useLocale();
  const resource = useNativeCollection(
    `/v1/time-accounts?${new URLSearchParams({ assignmentId, personId })}`,
    TimeAccountPageSchema,
  );
  const mutation = useNativeMutation();
  const [splitting, setSplitting] = useState<string | null>(null);
  const [discarding, setDiscarding] = useState<TimeAccount | null>(null);
  const account = resource.data?.items.find((item) => item.id === splitting);
  const days = discarding && accountDays(discarding);
  return (
    <NativePanel
      title="timeAccounts"
      phase={resource.phase}
      refreshing={resource.refreshing}
      error={resource.error}
      reload={resource.load}
      more={resource.data?.nextCursor ? resource.more : undefined}
    >
      {resource.data?.items.length ? (
        <AccountTable
          rows={resource.data.items}
          actions={
            manage ? { split: (row) => setSplitting(row.id), discard: setDiscarding } : undefined
          }
        />
      ) : (
        <p>{t('noAccounts')}</p>
      )}
      <StatusBanner error={mutation.error} message={mutation.message ? t('discarded') : null} />
      {account ? (
        <TimeAccountSplit
          key={`${account.id}:${account.updatedAt}`}
          account={account}
          after={resource.load}
        />
      ) : null}
      {discarding && days ? (
        <ConfirmDialog
          title={t('discardTitle', { period: formatDayRange(days.first, days.last, locale) })}
          confirmLabel={t('discard')}
          danger
          reason={{ label: common('fields.reason'), minLength: 10 }}
          onClose={() => setDiscarding(null)}
          onConfirm={(reason) =>
            mutation.save(
              `/v1/time-accounts/${discarding.id}/discard`,
              { reason },
              TimeAccountSchema,
              resource.load,
            )
          }
        >
          <p>{t('discardEffect')}</p>
        </ConfirmDialog>
      ) : null}
    </NativePanel>
  );
}
