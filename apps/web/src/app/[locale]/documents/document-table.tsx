'use client';

import { useLocale, useTranslations } from 'next-intl';
import type { NamedPersonnelDocument } from '@cueq/contracts';
import { StatusBadge } from '../../../components/StatusBadge';
import { formatDay } from '../../../shared/time/format';

export function DocumentTable({
  documents,
  selected,
  onSelect,
}: {
  documents: NamedPersonnelDocument[];
  selected: string | null;
  onSelect: (id: string) => void;
}) {
  const t = useTranslations('pages.documents');
  const fields = useTranslations('pages.nativeHr');
  const locale = useLocale();
  const day = (value: string | null) => (value ? formatDay(value, locale) : '–');
  return (
    <div className="cq-table-scroll">
      <table className="cq-data-table">
        <thead>
          <tr>
            <th scope="col">{fields('fields.title')}</th>
            <th scope="col">{fields('fields.personId')}</th>
            <th scope="col">{fields('fields.assignmentId')}</th>
            <th scope="col">{fields('fields.expiresAt')}</th>
            <th scope="col">{fields('fields.retainUntil')}</th>
          </tr>
        </thead>
        <tbody>
          {documents.map((document) => (
            <tr key={document.id}>
              <th scope="row">
                <button
                  type="button"
                  className="cq-btn-link"
                  aria-pressed={selected === document.id}
                  onClick={() => onSelect(document.id)}
                >
                  {document.title}
                </button>
                {document.withdrawnAt ? (
                  <StatusBadge status="WITHDRAWN" state="error" label={t('withdrawn')} />
                ) : null}
              </th>
              <td>{document.personName}</td>
              <td>{document.assignmentLabel}</td>
              <td>{day(document.expiresAt)}</td>
              <td>{day(document.retainUntil)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
