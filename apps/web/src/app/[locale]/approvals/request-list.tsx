'use client';

import type { WorkflowInboxItem, WorkflowInboxScope } from '@cueq/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { StatusBadge } from '../../../components/StatusBadge';
import { dueText, isOpen, requestLine, requestPerson } from './request-text';

export function RequestList({
  scope,
  items,
  selectedId,
  onSelect,
}: {
  scope: WorkflowInboxScope;
  items: WorkflowInboxItem[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const t = useTranslations('pages.approvals');
  const kind = useTranslations('app.status');
  const locale = useLocale();
  if (!items.length) return <p>{t(`empty.${scope}`)}</p>;
  return (
    <ul className="cq-request-list">
      {items.map((item) => (
        <li key={item.id}>
          <button
            type="button"
            aria-current={item.id === selectedId || undefined}
            onClick={() => onSelect(item.id)}
          >
            {scope === 'MINE' ? null : <strong>{requestPerson(item)}</strong>}
            <span>{requestLine(t, kind, item, locale)}</span>
            {isOpen(item) && scope !== 'MINE' ? (
              <small data-overdue={item.isOverdue || undefined}>{dueText(t, item, locale)}</small>
            ) : (
              <StatusBadge status={item.status} label={kind(item.status)} />
            )}
          </button>
        </li>
      ))}
    </ul>
  );
}
