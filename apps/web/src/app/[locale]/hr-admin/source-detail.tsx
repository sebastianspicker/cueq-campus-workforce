'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import {
  HrSourceRecordPageSchema,
  PersonnelOutboundChangePageSchema,
  ProfileChangeStatusSchema,
  type HrSource,
} from '@cueq/contracts';
import { FormField } from '../../../components/FormField';
import { DetailHeading } from '../../../shared/native-hr/detail-heading';
import { NativePanel } from '../../../shared/native-hr/native-panels';
import { useNativeCollection } from '../../../shared/native-hr/use-native-resource';
import { CsvReconciliation } from './source-csv';
import { SingleRecord } from './source-record';
import { OutboundTable, RecordTable } from './source-tables';

export function HrSourceDetail({ source }: { source: HrSource }) {
  const t = useTranslations('pages.hrAdmin');
  const common = useTranslations('pages.nativeHr');
  const base = `/v1/hr/sources/${source.id}`;
  const [status, setStatus] = useState('PENDING_SYNC');
  const conflicts = useNativeCollection(
    `${base}/outbound-changes?status=CONFLICT`,
    PersonnelOutboundChangePageSchema,
  );
  const outbound = useNativeCollection(
    `${base}/outbound-changes?status=${status}`,
    PersonnelOutboundChangePageSchema,
  );
  const records = useNativeCollection(`${base}/records`, HrSourceRecordPageSchema);
  const reload = () => Promise.all([conflicts.load(), outbound.load(), records.load()]);
  return (
    <>
      <DetailHeading>{source.name}</DetailHeading>
      <NativePanel
        title="hrAdminConflicts"
        phase={conflicts.phase}
        refreshing={conflicts.refreshing}
        error={conflicts.error}
        reload={conflicts.load}
        more={conflicts.data?.nextCursor ? conflicts.more : undefined}
      >
        {conflicts.data?.items.length ? (
          <OutboundTable changes={conflicts.data.items} />
        ) : (
          <p>{t('noConflicts')}</p>
        )}
      </NativePanel>
      <NativePanel
        title="outbound"
        phase={outbound.phase}
        refreshing={outbound.refreshing}
        error={outbound.error}
        reload={outbound.load}
        more={outbound.data?.nextCursor ? outbound.more : undefined}
      >
        <p>{t('outboundIntro')}</p>
        <FormField label={common('fields.status')}>
          <select value={status} onChange={(event) => setStatus(event.target.value)}>
            {ProfileChangeStatusSchema.options.map((option) => (
              <option key={option} value={option}>
                {common(`values.${option}`)}
              </option>
            ))}
          </select>
        </FormField>
        {outbound.data?.items.length ? (
          <OutboundTable changes={outbound.data.items} />
        ) : (
          <p>{t('noOutbound')}</p>
        )}
      </NativePanel>
      <NativePanel
        title="hrAdminRecords"
        phase={records.phase}
        refreshing={records.refreshing}
        error={records.error}
        reload={records.load}
        more={records.data?.nextCursor ? records.more : undefined}
      >
        {records.data?.items.length ? (
          <RecordTable records={records.data.items} />
        ) : (
          <p>{t('noRecords')}</p>
        )}
      </NativePanel>
      <CsvReconciliation sourceId={source.id} after={reload} />
      <SingleRecord sourceId={source.id} after={reload} />
    </>
  );
}
