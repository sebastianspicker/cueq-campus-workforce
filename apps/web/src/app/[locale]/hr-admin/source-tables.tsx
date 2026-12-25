'use client';

import { useLocale, useTranslations } from 'next-intl';
import type { PersonnelOutboundChange } from '@cueq/contracts';
import { formatDay } from '../../../shared/time/format';

export function RecordTable({
  records,
}: {
  records: Array<{
    id: string;
    personName: string;
    externalRecordId: string;
    revision: string;
    createdAt: string;
  }>;
}) {
  const t = useTranslations('pages.hrAdmin');
  const common = useTranslations('pages.nativeHr');
  const locale = useLocale();
  return (
    <div className="cq-table-scroll">
      <table className="cq-data-table">
        <thead>
          <tr>
            <th scope="col">{common('fields.personId')}</th>
            <th scope="col">{common('fields.externalRecordId')}</th>
            <th scope="col">{common('fields.revision')}</th>
            <th scope="col">{t('linkedOn')}</th>
          </tr>
        </thead>
        <tbody>
          {records.map((record) => (
            <tr key={record.id}>
              <th scope="row">{record.personName}</th>
              <td>{record.externalRecordId}</td>
              <td>{record.revision}</td>
              <td>{formatDay(record.createdAt, locale)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function OutboundTable({ changes }: { changes: PersonnelOutboundChange[] }) {
  const t = useTranslations('pages.hrAdmin');
  const common = useTranslations('pages.nativeHr');
  const locale = useLocale();
  return (
    <div className="cq-table-scroll">
      <table className="cq-data-table">
        <thead>
          <tr>
            <th scope="col">{common('fields.personId')}</th>
            <th scope="col">{common('fields.fieldKey')}</th>
            <th scope="col">{common('fields.requestedValue')}</th>
            <th scope="col">{common('fields.status')}</th>
            <th scope="col">{t('since_')}</th>
          </tr>
        </thead>
        <tbody>
          {changes.map((change) => (
            <tr key={change.id}>
              <th scope="row">{change.request.personName}</th>
              <td>{common(`fields.${change.request.fieldKey}`)}</td>
              <td>{change.request.requestedValue ?? t('removeRequested')}</td>
              <td>{common(`values.${change.status}`)}</td>
              <td>{formatDay(change.createdAt, locale)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
