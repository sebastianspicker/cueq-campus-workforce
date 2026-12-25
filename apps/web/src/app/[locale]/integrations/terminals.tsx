'use client';

import { useState } from 'react';
import { TerminalDeviceSchema, type TerminalDevice } from '@cueq/contracts';
import { useLocale, type useTranslations } from 'next-intl';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { FormField } from '../../../components/FormField';
import { StatusBadge } from '../../../components/StatusBadge';
import { StatusBanner } from '../../../components/StatusBanner';
import { ResourceSection } from '../../../shared/native-hr/resource-section';
import {
  useNativeMutation,
  useNativeResource,
} from '../../../shared/native-hr/use-native-resource';
import { lastContact } from './logic';

type TranslationFn = ReturnType<typeof useTranslations>;
const DeviceListSchema = TerminalDeviceSchema.array();

export function Terminals({ t, admin }: { t: TranslationFn; admin: boolean }) {
  const devices = useNativeResource('/v1/terminal/devices', DeviceListSchema);
  const locale = useLocale();
  const mutation = useNativeMutation();
  const [switching, setSwitching] = useState<TerminalDevice | null>(null);
  const action = switching?.isActive ? 'deactivate' : 'activate';
  return (
    <ResourceSection
      title={t('terminals')}
      resource={devices}
      empty={!devices.data?.length && t('noTerminals')}
      toolbar={<p>{t('terminalsIntro')}</p>}
    >
      <StatusBanner error={mutation.error} message={mutation.message ? t('terminalSaved') : null} />
      {devices.data?.length ? (
        <div className="cq-table-scroll">
          <table className="cq-data-table">
            <thead>
              <tr>
                <th scope="col">{t('terminal')}</th>
                <th scope="col">{t('terminalId')}</th>
                <th scope="col">{t('lastContact')}</th>
                <th scope="col">{t('lastErrors')}</th>
                <th scope="col">{t('state')}</th>
              </tr>
            </thead>
            <tbody>
              {devices.data.map((device) => (
                <tr key={device.id}>
                  <th scope="row">{device.name}</th>
                  <td className="cq-mono">{device.terminalId}</td>
                  <td>{lastContact(device.lastSeenAt, locale) ?? t('never')}</td>
                  <td>{device.lastErrorCount}</td>
                  <td>
                    <StatusBadge
                      status={device.isActive ? 'ACTIVE' : 'INACTIVE'}
                      label={t(device.isActive ? 'active' : 'inactive')}
                    />{' '}
                    {admin ? (
                      <button
                        type="button"
                        className="cq-btn-link"
                        aria-label={t(device.isActive ? 'deactivateNamed' : 'activateNamed', {
                          name: device.name ?? device.terminalId,
                        })}
                        onClick={() => setSwitching(device)}
                      >
                        {t(device.isActive ? 'deactivate' : 'activate')}
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {admin ? <RegisterTerminal t={t} after={devices.load} /> : null}
      {switching ? (
        <ConfirmDialog
          title={t(`${action}Title`, { name: switching.name ?? switching.terminalId })}
          confirmLabel={t(action)}
          onClose={() => setSwitching(null)}
          onConfirm={() =>
            mutation.send(
              `/v1/terminal/devices/${switching.id}`,
              { method: 'PATCH', body: JSON.stringify({ isActive: !switching.isActive }) },
              TerminalDeviceSchema,
              () => devices.load(),
            )
          }
        >
          <p>{t(`${action}TerminalEffect`)}</p>
        </ConfirmDialog>
      ) : null}
    </ResourceSection>
  );
}

function RegisterTerminal({ t, after }: { t: TranslationFn; after: () => Promise<unknown> }) {
  const mutation = useNativeMutation();
  const [terminalId, setTerminalId] = useState('');
  const [name, setName] = useState('');
  return (
    <details>
      <summary>{t('register')}</summary>
      <form
        className="cq-form-stack"
        onSubmit={(event) => {
          event.preventDefault();
          void mutation.save(
            '/v1/terminal/devices',
            { terminalId: terminalId.trim(), name: name.trim() || undefined },
            TerminalDeviceSchema,
            async () => {
              setTerminalId('');
              setName('');
              await after();
            },
          );
        }}
      >
        <div className="cq-grid-2">
          <FormField label={t('terminalId')} hint={t('terminalIdHint')} required>
            <input
              required
              maxLength={100}
              value={terminalId}
              onChange={(event) => setTerminalId(event.target.value)}
            />
          </FormField>
          <FormField label={t('terminalName')} hint={t('terminalNameHint')}>
            <input maxLength={200} value={name} onChange={(event) => setName(event.target.value)} />
          </FormField>
        </div>
        <button type="submit" disabled={mutation.loading}>
          {t('register')}
        </button>
      </form>
      <StatusBanner error={mutation.error} message={mutation.message ? t('registered') : null} />
    </details>
  );
}
