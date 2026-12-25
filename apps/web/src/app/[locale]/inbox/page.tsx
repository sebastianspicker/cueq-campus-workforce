'use client';

import { useState } from 'react';
import Link from 'next/link';
import {
  InboxNotificationPageSchema,
  InboxNotificationSchema,
  type InboxNotification,
} from '@cueq/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { PageShell } from '../../../components/PageShell';
import { StatusBanner } from '../../../components/StatusBanner';
import { ResourceSection } from '../../../shared/native-hr/resource-section';
import {
  useNativeCollection,
  useNativeMutation,
} from '../../../shared/native-hr/use-native-resource';
import { formatDateTime } from '../../../shared/time/format';
import { KINDS, linkTo } from './kinds';

export default function InboxPage() {
  const t = useTranslations('pages.inbox');
  const [unread, setUnread] = useState(false);
  const messages = useNativeCollection(
    `/v1/inbox${unread ? '?unread=true' : ''}`,
    InboxNotificationPageSchema,
  );
  const mutation = useNativeMutation();
  return (
    <PageShell
      title={t('title')}
      description={t('description')}
      headerAside={
        <label className="cq-checkbox-field">
          <input
            type="checkbox"
            checked={unread}
            onChange={(event) => setUnread(event.target.checked)}
          />
          {t('unreadOnly')}
        </label>
      }
    >
      <ResourceSection
        title={t('messages')}
        resource={messages}
        empty={!messages.data?.items.length && t(unread ? 'noUnread' : 'none')}
      >
        <StatusBanner error={mutation.error} message={mutation.message ? t('marked') : null} />
        <ul className="cq-list-stack">
          {messages.data?.items.map((item) => (
            <Message
              key={item.id}
              item={item}
              busy={mutation.loading}
              onRead={() =>
                void mutation.save(`/v1/inbox/${item.id}/read`, {}, InboxNotificationSchema, () =>
                  messages.load(),
                )
              }
            />
          ))}
        </ul>
      </ResourceSection>
    </PageShell>
  );
}

function Message({
  item,
  busy,
  onRead,
}: {
  item: InboxNotification;
  busy: boolean;
  onRead: () => void;
}) {
  const t = useTranslations('pages.inbox');
  const locale = useLocale();
  const target = KINDS[item.messageCode];
  const link = linkTo(locale, item.messageCode, item.resourceId);
  const text = target
    ? t(`kinds.${item.messageCode}`, { title: item.title ?? t('untitled') })
    : t('unknown');
  return (
    <li className="cq-list-item">
      <p>{item.readAt ? text : <strong>{text}</strong>}</p>
      <p className="cq-list-item-meta">
        {t(item.readAt ? 'receivedRead' : 'receivedUnread', {
          when: formatDateTime(item.createdAt, locale),
        })}
      </p>
      <div className="cq-inline-actions">
        {target && link ? (
          <Link href={link} aria-label={t('openNamed', { text })}>
            {t(`open.${target}`)}
          </Link>
        ) : null}
        {item.readAt ? null : (
          <button
            type="button"
            className="cq-btn-secondary cq-btn-sm"
            disabled={busy}
            aria-label={t('markReadNamed', { text })}
            onClick={onRead}
          >
            {t('markRead')}
          </button>
        )}
      </div>
    </li>
  );
}
