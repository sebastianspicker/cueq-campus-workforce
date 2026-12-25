'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import {
  CreateProfileChangeSchema,
  PersonnelFieldKeySchema,
  ProfileChangeSchema,
  type PersonnelProfile,
} from '@cueq/contracts';
import { FormField } from '../../../components/FormField';
import { StatusBanner } from '../../../components/StatusBanner';
import { useNativeMutation } from '../../../shared/native-hr/use-native-resource';

type FieldKey = (typeof PersonnelFieldKeySchema.options)[number];

/** `null` clears a value; a name can only be replaced. */
export function changePayload(
  profile: Pick<PersonnelProfile, 'fields'>,
  fieldKey: string,
  value: string,
  remove: boolean,
) {
  return CreateProfileChangeSchema.safeParse({
    fieldKey,
    requestedValue: remove ? null : value,
    expectedRevision: profile.fields.find((field) => field.key === fieldKey)?.revision ?? 0,
  });
}

export function ProfileRequest({
  profile,
  after,
}: {
  profile: PersonnelProfile;
  after: () => Promise<unknown>;
}) {
  const t = useTranslations('pages.personnel');
  const common = useTranslations('pages.nativeHr');
  const [fieldKey, setFieldKey] = useState<FieldKey | ''>('');
  const [value, setValue] = useState('');
  const [remove, setRemove] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const mutation = useNativeMutation();
  const removable =
    Boolean(fieldKey) &&
    !['firstName', 'lastName'].includes(fieldKey) &&
    profile.fields.some((field) => field.key === fieldKey && field.value !== null);
  return (
    <details>
      <summary>{t('requestChange')}</summary>
      <p>{t('requestHint')}</p>
      <form
        className="cq-native-form"
        onSubmit={(event) => {
          event.preventDefault();
          const body = changePayload(profile, fieldKey, value, removable && remove);
          setInvalid(!body.success);
          if (!body.success) return;
          void mutation
            .save('/v1/personnel/changes', body.data, ProfileChangeSchema, after)
            .then((saved) => {
              if (!saved) return;
              setFieldKey('');
              setValue('');
              setRemove(false);
            });
        }}
      >
        <fieldset disabled={mutation.loading}>
          <FormField label={common('fields.fieldKey')} required>
            <select
              required
              value={fieldKey}
              onChange={(event) => setFieldKey(event.target.value as FieldKey | '')}
            >
              <option value="">{common('choose')}</option>
              {PersonnelFieldKeySchema.options.map((key) => (
                <option key={key} value={key}>
                  {common(`fields.${key}`)}
                </option>
              ))}
            </select>
          </FormField>
          {removable ? (
            <label className="cq-checkbox-field">
              <input
                type="checkbox"
                checked={remove}
                onChange={(event) => setRemove(event.target.checked)}
              />
              {t('removeValue')}
            </label>
          ) : null}
          {removable && remove ? null : (
            <FormField label={t('newValue')} required>
              <textarea
                required
                rows={3}
                maxLength={2000}
                value={value}
                onChange={(event) => setValue(event.target.value)}
              />
            </FormField>
          )}
          <button type="submit">{t('requestChange')}</button>
        </fieldset>
      </form>
      <StatusBanner
        message={mutation.message ? t('requested') : null}
        error={invalid ? common('invalid') : mutation.error}
      />
    </details>
  );
}
