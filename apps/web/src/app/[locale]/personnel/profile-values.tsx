'use client';

import { useTranslations } from 'next-intl';
import { PersonnelFieldKeySchema, type PersonnelProfile } from '@cueq/contracts';

/** All six fields, so that a missing entry is as visible as a filled one. */
export function ProfileValues({ profile }: { profile: PersonnelProfile }) {
  const t = useTranslations('pages.personnel');
  const fields = useTranslations('pages.nativeHr');
  return (
    <dl className="cq-kv-grid">
      {PersonnelFieldKeySchema.options.map((key) => {
        const entry = profile.fields.find((field) => field.key === key);
        const value =
          entry?.value ??
          (key === 'firstName' ? profile.firstName : key === 'lastName' ? profile.lastName : null);
        return (
          <div key={key}>
            <dt>{fields(`fields.${key}`)}</dt>
            <dd>{value ?? <span className="cq-text-muted">{t('notRecorded')}</span>}</dd>
            {entry?.ownerSystemId ? <dd className="cq-text-muted">{t('keptInSource')}</dd> : null}
          </div>
        );
      })}
    </dl>
  );
}
