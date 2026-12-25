'use client';

import { useEffect } from 'react';
import { OnCallDeploymentPageSchema, type OnCallDeployment } from '@cueq/contracts';
import { useTranslations } from 'next-intl';
import { PickerStatus } from '../../../shared/native-hr/picker-status';
import { useNativeCollection } from '../../../shared/native-hr/use-native-resource';
import { CallOutItem } from './call-out-item';
import { listPath, RECENT_CALL_OUT_MS } from './oncall-model';

export function CallOuts({
  unitId,
  past,
  now,
  version,
  onChanged,
}: {
  unitId: string | null;
  past: boolean;
  now: number;
  version: number;
  onChanged: (message: string) => void;
}) {
  const t = useTranslations('pages.oncall');
  const from = past ? undefined : new Date(now - RECENT_CALL_OUT_MS).toISOString();
  const list = useNativeCollection(
    listPath('deployments', unitId, { from, order: 'desc' }),
    OnCallDeploymentPageSchema,
  );
  const { load } = list;
  useEffect(() => {
    if (version) void load();
  }, [version, load]);
  const title = t(past ? 'callOuts.all' : 'callOuts.recent');
  return (
    <section aria-label={title}>
      <h2>{title}</h2>
      <PickerStatus phase={list.phase} empty={false} onReload={list.load} />
      {list.error && list.data ? <p role="alert">{list.error}</p> : null}
      {list.data ? <CallOutList items={list.data.items} onChanged={onChanged} /> : null}
      {list.data?.nextCursor ? (
        <button type="button" className="cq-btn-secondary" onClick={() => void list.more()}>
          {t('more')}
        </button>
      ) : null}
    </section>
  );
}

export function CallOutList({
  items,
  onChanged,
}: {
  items: OnCallDeployment[];
  onChanged: (message: string) => void;
}) {
  const t = useTranslations('pages.oncall');
  if (!items.length) return <p>{t('callOuts.none')}</p>;
  return (
    <ul className="cq-checks">
      {items.map((call) => (
        <CallOutItem key={call.id} call={call} onChanged={onChanged} />
      ))}
    </ul>
  );
}
