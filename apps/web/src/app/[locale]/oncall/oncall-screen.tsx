'use client';

import { useState } from 'react';
import type { UserProfile } from '@cueq/contracts';
import { useTranslations } from 'next-intl';
import { PageShell } from '../../../components/PageShell';
import { StatusBanner } from '../../../components/StatusBanner';
import { OrganizationPicker } from '../../../shared/native-hr/organization-picker';
import { CallOuts } from './call-outs';
import { isHrRole, managesOnCall } from './oncall-model';
import { RestCheck } from './rest-check';
import { RotationForm } from './rotation-form';
import { Rotations } from './rotations';

export function OnCall({ profile }: { profile: UserProfile }) {
  const t = useTranslations('pages.oncall');
  const manages = managesOnCall(profile.role);
  const [unitId, setUnit] = useState<string>(profile.organizationUnitId);
  const [past, setPast] = useState(false);
  const [now] = useState(() => Date.now());
  const [version, setVersion] = useState(0);
  const [message, setMessage] = useState<string | null>(null);
  /** Managers see a unit, everybody else their own. */
  const scope = manages ? unitId : null;

  function changed(text: string) {
    setMessage(text);
    setVersion((value) => value + 1);
  }

  return (
    <PageShell title={t('title')} description={t(manages ? 'description' : 'ownDescription')}>
      <div className="cq-block-row">
        {isHrRole(profile.role) ? (
          <OrganizationPicker
            idEntry
            value={unitId}
            onChange={(id) => {
              setUnit(id);
              setMessage(null);
            }}
          />
        ) : null}
        <label className="cq-checkbox-field">
          <input type="checkbox" checked={past} onChange={(e) => setPast(e.target.checked)} />
          {t('showPast')}
        </label>
      </div>
      <StatusBanner message={message} />
      {manages ? null : <p className="cq-notice">{t('tellWhom')}</p>}
      {manages && !unitId ? (
        <p>{t('noUnit')}</p>
      ) : (
        <>
          <Rotations
            key={`rotations-${scope}`}
            version={version}
            unitId={scope}
            manages={manages}
            past={past}
            now={now}
            onChanged={changed}
          />
          <CallOuts
            key={`calls-${scope}`}
            version={version}
            unitId={scope}
            past={past}
            now={now}
            onChanged={changed}
          />
          {manages ? <RotationForm key={scope} unitId={unitId} onDone={changed} /> : null}
        </>
      )}
      <RestCheck profile={profile} unitId={unitId} />
    </PageShell>
  );
}
