'use client';

import { useEffect } from 'react';
import { OnCallRotationPageSchema, type OnCallRotation } from '@cueq/contracts';
import { useTranslations } from 'next-intl';
import { PickerStatus } from '../../../shared/native-hr/picker-status';
import { useNativeCollection } from '../../../shared/native-hr/use-native-resource';
import { listPath, rotationState } from './oncall-model';
import { RotationItem } from './rotation-item';

interface Props {
  unitId: string | null;
  manages: boolean;
  now: number;
  /** Rises with every change, so that the lists load again. */
  version: number;
  onChanged: (message: string) => void;
}

export function Rotations({ past, ...props }: Props & { past: boolean }) {
  const t = useTranslations('pages.oncall');
  return (
    <>
      <RotationSection {...props} title={t('rotations.upcoming')} empty={t('rotations.none')} />
      {past ? (
        <RotationSection
          {...props}
          over
          title={t('rotations.past')}
          empty={t('rotations.nonePast')}
        />
      ) : null}
    </>
  );
}

function RotationSection({
  unitId,
  manages,
  now,
  version,
  onChanged,
  over = false,
  title,
  empty,
}: Props & { over?: boolean; title: string; empty: string }) {
  const t = useTranslations('pages.oncall');
  const at = new Date(now).toISOString();
  const list = useNativeCollection(
    listPath('rotations', unitId, over ? { to: at, order: 'desc' } : { from: at }),
    OnCallRotationPageSchema,
  );
  const { load } = list;
  useEffect(() => {
    if (version) void load();
  }, [version, load]);
  const items = list.data
    ? list.data.items.filter((item) => (rotationState(item, now) === 'over') === over)
    : null;
  return (
    <section aria-label={title}>
      <h2>{title}</h2>
      <PickerStatus phase={list.phase} empty={false} onReload={list.load} />
      {list.error && list.data ? <p role="alert">{list.error}</p> : null}
      {items ? (
        <RotationList
          items={items}
          empty={empty}
          manages={manages}
          now={now}
          onChanged={onChanged}
        />
      ) : null}
      {list.data?.nextCursor ? (
        <button type="button" className="cq-btn-secondary" onClick={() => void list.more()}>
          {t('more')}
        </button>
      ) : null}
    </section>
  );
}

export function RotationList({
  items,
  empty,
  manages,
  now,
  onChanged,
}: {
  items: OnCallRotation[];
  empty: string;
  manages: boolean;
  now: number;
  onChanged: (message: string) => void;
}) {
  if (!items.length) return <p>{empty}</p>;
  return (
    <ul className="cq-checks">
      {items.map((rotation) => (
        <RotationItem
          key={rotation.id}
          rotation={rotation}
          manages={manages}
          state={rotationState(rotation, now)}
          onChanged={onChanged}
        />
      ))}
    </ul>
  );
}
