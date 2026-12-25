'use client';

import { useEffect, useState } from 'react';
import {
  RosterDeleteResponseSchema,
  RosterPublishResponseSchema,
  type RosterDetail,
} from '@cueq/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { StatusBanner } from '../../../components/StatusBanner';
import { useNativeMutation } from '../../../shared/native-hr/use-native-resource';
import { periodText, understaffed, type Conflict } from './roster-model';

/** Publishing and deleting a roster; both ask first. */
export function RosterActions({
  roster,
  onConflicts,
  onPublished,
  onDeleted,
}: {
  roster: RosterDetail;
  onConflicts: (conflicts: Conflict[]) => void;
  onPublished: (message: string) => unknown;
  onDeleted: (message: string) => void;
}) {
  const t = useTranslations('pages.roster');
  const locale = useLocale();
  const mutation = useNativeMutation();
  const [asking, setAsking] = useState<'publish' | 'delete' | null>(null);
  useEffect(() => onConflicts(mutation.conflicts), [mutation.conflicts, onConflicts]);
  const path = `/v1/rosters/${encodeURIComponent(roster.id)}`;
  const draft = roster.status === 'DRAFT';
  const short = understaffed(roster.shifts).length;
  const count = roster.shifts.length;
  const period = periodText(roster, locale);

  async function publish() {
    const sent = await mutation.save(`${path}/publish`, {}, RosterPublishResponseSchema);
    if (sent) await onPublished(t('detail.published'));
  }
  async function remove() {
    const sent = await mutation.send(path, { method: 'DELETE' }, RosterDeleteResponseSchema);
    if (sent) onDeleted(t('detail.deleted'));
  }

  return (
    <>
      {draft && !count ? <p className="cq-notice">{t('detail.publishEmpty')}</p> : null}
      {draft && short ? (
        <p className="cq-notice">{t('detail.publishShort', { count: short })}</p>
      ) : null}
      <div className="cq-inline-actions">
        {draft ? (
          <button
            type="button"
            disabled={mutation.loading || !count || short > 0}
            onClick={() => setAsking('publish')}
          >
            {t('detail.publish')}
          </button>
        ) : null}
        {draft || !count ? (
          <button
            type="button"
            className="cq-btn-secondary"
            disabled={mutation.loading}
            onClick={() => setAsking('delete')}
          >
            {t('detail.delete')}
          </button>
        ) : null}
      </div>
      <StatusBanner error={mutation.error} />
      {asking === 'publish' ? (
        <ConfirmDialog
          title={t('detail.publishTitle')}
          confirmLabel={t('detail.publish')}
          onConfirm={publish}
          onClose={() => setAsking(null)}
        >
          <p>{t('detail.publishText', { period, count })}</p>
        </ConfirmDialog>
      ) : null}
      {asking === 'delete' ? (
        <ConfirmDialog
          danger
          title={t('detail.deleteTitle')}
          confirmLabel={t('detail.delete')}
          onConfirm={remove}
          onClose={() => setAsking(null)}
        >
          <p>{t('detail.deleteText', { period, count })}</p>
        </ConfirmDialog>
      ) : null}
    </>
  );
}
