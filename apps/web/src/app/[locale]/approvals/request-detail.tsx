'use client';

import { useEffect, useRef } from 'react';
import Link from 'next/link';
import type { WorkflowInboxItem } from '@cueq/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { LeaveContext } from './leave-context';
import { RequestDecision } from './request-decision';
import { requestFacts, requestLine, requestPerson, requestStations } from './request-text';

/** One request; render it with the request's id as its key, so that nothing typed moves on. */
export function RequestDetail({
  item,
  selfId,
  onDone,
  onOutOfDate,
}: {
  item: WorkflowInboxItem;
  selfId: string;
  onDone: (action: WorkflowInboxItem['availableActions'][number]) => Promise<unknown>;
  onOutOfDate: () => Promise<unknown>;
}) {
  const own = (item.subjectPersonId ?? item.requesterId) === selfId;
  const t = useTranslations('pages.approvals');
  const kind = useTranslations('app.status');
  const locale = useLocale();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  const person = requestPerson(item);
  const filedByOther = item.requesterName && item.requesterName !== person;
  return (
    <article className="cq-detail" aria-labelledby="request-title">
      <h2 id="request-title" ref={heading} tabIndex={-1}>
        {own ? t(`type.${item.type}`) : t('titleOf', { type: t(`type.${item.type}`), person })}
      </h2>
      <ol className="cq-route" aria-label={t('route')}>
        {requestStations(t, item, locale).map((station) => (
          <li
            key={station.key}
            data-state={station.state}
            aria-current={station.state === 'current' ? 'step' : undefined}
          >
            <strong>{station.title}</strong>
            {station.detail}
          </li>
        ))}
      </ol>
      <dl className="cq-kv-grid">
        {requestFacts(t, kind, item, locale).map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
        {filedByOther ? (
          <div>
            <dt>{t('filedBy')}</dt>
            <dd>{item.requesterName}</dd>
          </div>
        ) : null}
        {item.reason ? (
          <div>
            <dt>{t('reason')}</dt>
            <dd>{item.reason}</dd>
          </div>
        ) : null}
        {item.decisionReason ? (
          <div>
            <dt>{t('decisionNote')}</dt>
            <dd>{item.decisionReason}</dd>
          </div>
        ) : null}
        {!own && item.facts?.type === 'LEAVE_REQUEST' ? (
          <LeaveContext item={item} facts={item.facts} />
        ) : null}
      </dl>
      {item.type === 'POST_CLOSE_CORRECTION' ? (
        <p>
          <Link href={`/${locale}/closing?period=${item.entityId}`}>{t('toClosing')}</Link>
        </p>
      ) : null}
      <RequestDecision
        item={item}
        line={requestLine(t, kind, item, locale)}
        selfId={selfId}
        onDone={onDone}
        onOutOfDate={onOutOfDate}
      />
    </article>
  );
}
