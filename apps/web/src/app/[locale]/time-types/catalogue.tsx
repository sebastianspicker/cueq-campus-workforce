'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { TimeTypeListSchema, TimeTypeSchema, type TimeType } from '@cueq/contracts';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { SectionCard } from '../../../components/SectionCard';
import { StatusBanner } from '../../../components/StatusBanner';
import { ResourceSection } from '../../../shared/native-hr/resource-section';
import {
  useNativeMutation,
  useNativeResource,
} from '../../../shared/native-hr/use-native-resource';
import { CreateTimeType, KindList, RenameTimeType } from './time-type-forms';
import { TimeTypeTable, typeName } from './time-type-table';

export function TimeTypeCatalogue() {
  const t = useTranslations('pages.timeTypes');
  const locale = useLocale();
  const types = useNativeResource('/v1/time-types?includeInactive=true', TimeTypeListSchema);
  const mutation = useNativeMutation();
  const [renaming, setRenaming] = useState<TimeType | null>(null);
  const [switching, setSwitching] = useState<TimeType | null>(null);
  const [done, setDone] = useState<'renamed' | 'offDone' | 'onDone'>('renamed');
  const action = switching?.isActive ? 'off' : 'on';

  function change(type: TimeType, body: object, outcome: typeof done) {
    setDone(outcome);
    return mutation.send(
      `/v1/time-types/${type.id}`,
      { method: 'PATCH', body: JSON.stringify(body) },
      TimeTypeSchema,
      () => types.load(),
    );
  }

  return (
    <>
      <ResourceSection title={t('list')} resource={types} empty={!types.data?.length && t('empty')}>
        <StatusBanner error={mutation.error} message={mutation.message ? t(done) : null} />
        {types.data?.length ? (
          <TimeTypeTable types={types.data} onRename={setRenaming} onSwitch={setSwitching} />
        ) : null}
      </ResourceSection>
      {renaming ? (
        <RenameTimeType
          key={renaming.id}
          type={renaming}
          onClose={() => setRenaming(null)}
          onSave={async (names) => {
            if (await change(renaming, names, 'renamed')) setRenaming(null);
          }}
        />
      ) : null}
      <CreateTimeType reload={types.load} />
      <SectionCard>
        <h2>{t('kinds')}</h2>
        <KindList />
      </SectionCard>
      {switching ? (
        <ConfirmDialog
          title={t(`${action}Title`, { name: typeName(switching, locale) })}
          confirmLabel={t(action)}
          danger={switching.isActive}
          onClose={() => setSwitching(null)}
          onConfirm={() => change(switching, { isActive: !switching.isActive }, `${action}Done`)}
        >
          <p>{t(`${action}Effect`)}</p>
        </ConfirmDialog>
      ) : null}
    </>
  );
}
