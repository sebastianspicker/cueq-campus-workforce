'use client';

import { useTranslations } from 'next-intl';
import { PersonnelOrganizationPageSchema } from '@cueq/contracts';
import { NativePanel } from '../../../shared/native-hr/native-panels';
import { useNativeCollection } from '../../../shared/native-hr/use-native-resource';

export function PersonnelOrganizations() {
  const t = useTranslations('pages.personnel');
  const resource = useNativeCollection(
    '/v1/personnel/organizations',
    PersonnelOrganizationPageSchema,
  );
  const names = new Map(resource.data?.items.map((unit) => [unit.id, unit.name]));
  return (
    <NativePanel
      title="organizations"
      phase={resource.phase}
      refreshing={resource.refreshing}
      error={resource.error}
      reload={resource.load}
      more={resource.data?.nextCursor ? resource.more : undefined}
    >
      {resource.data?.items.length ? (
        <ul className="cq-list-stack">
          {resource.data.items.map((unit) => (
            <li key={unit.id}>
              <strong>{unit.name}</strong>
              {unit.parentId && names.has(unit.parentId) ? (
                <p>{t('partOf', { unit: names.get(unit.parentId) ?? '' })}</p>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p>{t('noUnits')}</p>
      )}
    </NativePanel>
  );
}
