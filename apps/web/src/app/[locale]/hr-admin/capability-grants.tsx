'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import {
  CapabilityGrantSchema,
  HrCapabilitySchema,
  NamedCapabilityGrantPageSchema,
  type NamedCapabilityGrant,
} from '@cueq/contracts';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { FormField } from '../../../components/FormField';
import { StatusBanner } from '../../../components/StatusBanner';
import { NativePanel } from '../../../shared/native-hr/native-panels';
import { PersonPicker } from '../../../shared/native-hr/person-picker';
import {
  useNativeCollection,
  useNativeMutation,
} from '../../../shared/native-hr/use-native-resource';
import { GrantForm } from './grant-form';
import { rightKey } from './grant-logic';
import { GrantTable } from './grant-table';

const noFilter = { granteeId: '', granteeName: '', capability: '', active: '' };

export function CapabilityGrants() {
  const t = useTranslations('pages.hrAdmin');
  const fields = useTranslations('pages.nativeHr');
  const [filter, setFilter] = useState(noFilter);
  const params = new URLSearchParams(
    Object.entries({
      granteeId: filter.granteeId,
      capability: filter.capability,
      active: filter.active,
    }).filter(([, value]) => value),
  );
  const grants = useNativeCollection(
    `/v1/hr/capability-grants${params.size ? `?${params}` : ''}`,
    NamedCapabilityGrantPageSchema,
  );
  const mutation = useNativeMutation();
  const [revoking, setRevoking] = useState<NamedCapabilityGrant | null>(null);
  return (
    <NativePanel
      title="grants"
      phase={grants.phase}
      refreshing={grants.refreshing}
      error={grants.error}
      reload={grants.load}
      more={grants.data?.nextCursor ? grants.more : undefined}
    >
      <p>{t('grantsIntro')}</p>
      <div className="cq-grid-3">
        <PersonPicker
          label={fields('fields.personId')}
          value={filter.granteeId}
          valueName={filter.granteeName}
          onChange={(granteeId, granteeName) => setFilter({ ...filter, granteeId, granteeName })}
        />
        <FormField label={fields('fields.capability')}>
          <select
            value={filter.capability}
            onChange={(event) => setFilter({ ...filter, capability: event.target.value })}
          >
            <option value="">{t('allRights')}</option>
            {HrCapabilitySchema.options.map((option) => (
              <option key={option} value={option}>
                {t(`right.${rightKey(option)}`)}
              </option>
            ))}
          </select>
        </FormField>
        <FormField label={fields('fields.status')}>
          <select
            value={filter.active}
            onChange={(event) => setFilter({ ...filter, active: event.target.value })}
          >
            <option value="">{fields('all')}</option>
            <option value="true">{t('state.active')}</option>
            <option value="false">{t('inactive')}</option>
          </select>
        </FormField>
      </div>
      {grants.data?.items.length ? (
        <GrantTable grants={grants.data.items} onRevoke={setRevoking} />
      ) : grants.refreshing ? null : (
        <p>{t('noGrants')}</p>
      )}
      <StatusBanner error={mutation.error} message={mutation.message ? t('revoked') : null} />
      <GrantForm after={grants.load} />
      {revoking ? (
        <ConfirmDialog
          title={t('revokeTitle', { name: revoking.granteeName ?? t('unknownPerson') })}
          confirmLabel={t('revoke')}
          danger
          reason={{ label: fields('fields.reason'), minLength: 1 }}
          onClose={() => setRevoking(null)}
          onConfirm={(reason) =>
            mutation.save(
              `/v1/hr/capability-grants/${revoking.id}/revoke`,
              { reason },
              CapabilityGrantSchema,
              grants.load,
            )
          }
        >
          <p>{t('revokeEffect', { right: t(`right.${rightKey(revoking.capability)}`) })}</p>
        </ConfirmDialog>
      ) : null}
    </NativePanel>
  );
}
