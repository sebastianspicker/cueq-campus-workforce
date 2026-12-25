'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { CapabilityGrantSchema, CapabilityScopeSchema, HrCapabilitySchema } from '@cueq/contracts';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { FormField } from '../../../components/FormField';
import { StatusBanner } from '../../../components/StatusBanner';
import { PersonPicker } from '../../../shared/native-hr/person-picker';
import { useMe } from '../../../shared/native-hr/use-me';
import { useNativeMutation } from '../../../shared/native-hr/use-native-resource';
import { formatDay } from '../../../shared/time/format';
import { emptyGrant, grantPayload, rightKey, type GrantDraft } from './grant-logic';
import { GrantTarget } from './grant-target';

type Change = (next: Partial<GrantDraft>) => void;

/** Whoever is responsible for a task sees and completes it without a right. */
const GRANTABLE = HrCapabilitySchema.exclude(['tasks.read', 'tasks.complete']).options;

function RightAndScope({ draft, onChange }: { draft: GrantDraft; onChange: Change }) {
  const t = useTranslations('pages.hrAdmin');
  const fields = useTranslations('pages.nativeHr');
  return (
    <>
      <FormField
        label={fields('fields.capability')}
        hint={draft.capability ? t(`rightHint.${rightKey(draft.capability)}`) : undefined}
        required
      >
        <select
          required
          value={draft.capability}
          onChange={(event) => onChange({ capability: event.target.value })}
        >
          <option value="">{fields('choose')}</option>
          {GRANTABLE.map((option) => (
            <option key={option} value={option}>
              {t(`right.${rightKey(option)}`)}
            </option>
          ))}
        </select>
      </FormField>
      <FormField label={t('appliesTo')} required>
        <select
          required
          value={draft.scope}
          onChange={(event) =>
            onChange({ scope: event.target.value, targetId: '', targetName: '' })
          }
        >
          <option value="">{fields('choose')}</option>
          {CapabilityScopeSchema.options.map((option) => (
            <option key={option} value={option}>
              {fields(`values.${option}`)}
            </option>
          ))}
        </select>
      </FormField>
      <GrantTarget
        draft={draft}
        onChange={(targetId, targetName) => onChange({ targetId, targetName })}
      />
      {draft.scope === 'GLOBAL' ? <p className="cq-notice">{t('globalWarning')}</p> : null}
    </>
  );
}

function Summary({ draft }: { draft: GrantDraft }) {
  const t = useTranslations('pages.hrAdmin');
  const fields = useTranslations('pages.nativeHr');
  const locale = useLocale();
  const from = formatDay(draft.from, locale);
  return (
    <>
      <p>
        {t('summary', {
          name: draft.granteeName,
          right: t(`right.${rightKey(draft.capability)}`),
          scope: fields(`values.${draft.scope}`),
        })}
        {draft.targetName ? ` (${draft.targetName})` : ''}
      </p>
      <p>
        {draft.to ? t('fromTo', { from, to: formatDay(draft.to, locale) }) : t('since', { from })}
      </p>
      {draft.scope === 'GLOBAL' ? <p className="cq-notice">{t('globalWarning')}</p> : null}
    </>
  );
}

export function GrantForm({ after }: { after: () => Promise<unknown> }) {
  const t = useTranslations('pages.hrAdmin');
  const fields = useTranslations('pages.nativeHr');
  const me = useMe();
  const [draft, setDraft] = useState(emptyGrant);
  const [invalid, setInvalid] = useState(false);
  const [asking, setAsking] = useState(false);
  const mutation = useNativeMutation();
  const change: Change = (next) => setDraft((old) => ({ ...old, ...next }));
  const self = Boolean(draft.granteeId) && draft.granteeId === me.id;
  return (
    <details>
      <summary>{t('create')}</summary>
      <form
        className="cq-native-form"
        onSubmit={(event) => {
          event.preventDefault();
          const ready = !self && grantPayload(draft) !== null;
          setInvalid(!ready);
          setAsking(ready);
        }}
      >
        <fieldset disabled={mutation.loading}>
          <PersonPicker
            label={fields('fields.granteeId')}
            required
            value={draft.granteeId}
            valueName={draft.granteeName}
            error={self ? t('notYourself') : null}
            onChange={(granteeId, granteeName) => change({ granteeId, granteeName })}
          />
          <RightAndScope draft={draft} onChange={change} />
          <div className="cq-grid-2">
            <FormField label={t('firstDay')} required>
              <input
                type="date"
                required
                value={draft.from}
                onChange={(event) => change({ from: event.target.value })}
              />
            </FormField>
            <FormField label={t('lastDay')} hint={t('lastDayHint')}>
              <input
                type="date"
                min={draft.from}
                value={draft.to}
                onChange={(event) => change({ to: event.target.value })}
              />
            </FormField>
          </div>
          <FormField label={fields('fields.reason')} required>
            <textarea
              required
              rows={3}
              maxLength={1000}
              value={draft.reason}
              onChange={(event) => change({ reason: event.target.value })}
            />
          </FormField>
          <button type="submit">{t('create')}</button>
        </fieldset>
      </form>
      <StatusBanner
        message={mutation.message ? t('created') : null}
        error={invalid ? fields('invalid') : mutation.error}
      />
      {asking ? (
        <ConfirmDialog
          title={t('createTitle', { name: draft.granteeName })}
          confirmLabel={t('create')}
          onClose={() => setAsking(false)}
          onConfirm={() =>
            mutation
              .save('/v1/hr/capability-grants', grantPayload(draft), CapabilityGrantSchema, after)
              .then((saved) => {
                if (saved) setDraft(emptyGrant);
              })
          }
        >
          <Summary draft={draft} />
        </ConfirmDialog>
      ) : null}
    </details>
  );
}
