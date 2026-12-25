'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { ProfileChangeStatusSchema, type ProfileChange } from '@cueq/contracts';
import { FormField } from '../../../components/FormField';
import { StatusBadge } from '../../../components/StatusBadge';
import { NativePanel } from '../../../shared/native-hr/native-panels';
import { useMe } from '../../../shared/native-hr/use-me';
import { formatDay } from '../../../shared/time/format';
import { ProfileReview } from './profile-review';
import type { useProfileChanges } from './use-profile-changes';

export type NamedChange = ProfileChange & { personName: string };

export function ChangeTable({
  items,
  reviewable,
  onReview,
}: {
  items: NamedChange[];
  reviewable: (change: NamedChange) => boolean;
  onReview: (change: NamedChange) => void;
}) {
  const t = useTranslations('pages.personnel');
  const common = useTranslations('pages.nativeHr');
  const locale = useLocale();
  return (
    <div className="cq-table-scroll">
      <table className="cq-data-table">
        <thead>
          <tr>
            <th scope="col">{common('fields.personId')}</th>
            <th scope="col">{common('fields.fieldKey')}</th>
            <th scope="col">{t('newValue')}</th>
            <th scope="col">{t('requestedOn')}</th>
            <th scope="col">{common('fields.status')}</th>
            <th scope="col">{common('fields.reason')}</th>
          </tr>
        </thead>
        <tbody>
          {items.map((change) => (
            <tr key={change.id}>
              <th scope="row">{change.personName}</th>
              <td>{common(`fields.${change.fieldKey}`)}</td>
              <td>{change.requestedValue ?? t('valueRemoved')}</td>
              <td>{formatDay(change.createdAt, locale)}</td>
              <td>
                <StatusBadge
                  status={change.status}
                  state={change.status === 'PENDING_APPROVAL' ? 'due' : undefined}
                  label={common(`values.${change.status}`)}
                />
                {reviewable(change) ? (
                  <button type="button" className="cq-btn-link" onClick={() => onReview(change)}>
                    {t('reviewOf', {
                      field: common(`fields.${change.fieldKey}`),
                      name: change.personName,
                    })}
                  </button>
                ) : null}
              </td>
              <td>{change.reason}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ProfileChangesPanel({
  changes,
  after,
}: {
  changes: ReturnType<typeof useProfileChanges>;
  after: () => Promise<unknown>;
}) {
  const t = useTranslations('pages.personnel');
  const common = useTranslations('pages.nativeHr');
  const me = useMe();
  const [reviewing, setReviewing] = useState<NamedChange | null>(null);
  return (
    <NativePanel
      title="changeRequests"
      phase={changes.phase}
      refreshing={changes.refreshing}
      error={changes.error}
      reload={changes.load}
      more={changes.data?.nextCursor ? changes.more : undefined}
    >
      <FormField label={common('fields.status')}>
        <select value={changes.status} onChange={(event) => changes.setStatus(event.target.value)}>
          <option value="">{common('all')}</option>
          {ProfileChangeStatusSchema.options.map((option) => (
            <option key={option} value={option}>
              {common(`values.${option}`)}
            </option>
          ))}
        </select>
      </FormField>
      {changes.data?.items.length ? (
        <ChangeTable
          items={changes.data.items}
          reviewable={(change) =>
            me.can('profile.approve') &&
            change.status === 'PENDING_APPROVAL' &&
            change.personId !== me.id
          }
          onReview={setReviewing}
        />
      ) : (
        <p>{t('noChanges')}</p>
      )}
      {reviewing ? (
        <ProfileReview
          key={reviewing.id}
          change={reviewing}
          after={after}
          onDone={() => setReviewing(null)}
        />
      ) : null}
    </NativePanel>
  );
}
