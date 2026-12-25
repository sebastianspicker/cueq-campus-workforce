'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { CreatePersonnelDocumentSchema, PersonnelDocumentSchema } from '@cueq/contracts';
import { FormField } from '../../../components/FormField';
import { StatusBanner } from '../../../components/StatusBanner';
import { AssignmentPicker } from '../../../shared/native-hr/assignment-picker';
import { PersonPicker } from '../../../shared/native-hr/person-picker';
import { useNativeMutation } from '../../../shared/native-hr/use-native-resource';
import { dayEnd } from './document-logic';

const empty = {
  personId: '',
  personName: '',
  assignmentId: '',
  title: '',
  expires: '',
  retain: '',
};

export function DocumentCreate({
  after,
  onCreated,
}: {
  after: () => Promise<unknown>;
  onCreated: (id: string) => void;
}) {
  const t = useTranslations('pages.documents');
  const fields = useTranslations('pages.nativeHr');
  const [draft, setDraft] = useState(empty);
  const [invalid, setInvalid] = useState(false);
  const mutation = useNativeMutation();
  const change = (next: Partial<typeof empty>) => setDraft((old) => ({ ...old, ...next }));
  return (
    <details>
      <summary>{t('create')}</summary>
      <p>{t('createHint')}</p>
      <form
        className="cq-native-form"
        onSubmit={(event) => {
          event.preventDefault();
          const body = CreatePersonnelDocumentSchema.safeParse({
            personId: draft.personId,
            assignmentId: draft.assignmentId,
            title: draft.title,
            expiresAt: dayEnd(draft.expires),
            retainUntil: dayEnd(draft.retain),
          });
          setInvalid(!body.success);
          if (!body.success) return;
          void mutation
            .save('/v1/documents', body.data, PersonnelDocumentSchema, after)
            .then((saved) => {
              if (!saved) return;
              setDraft(empty);
              onCreated(saved.id);
            });
        }}
      >
        <fieldset disabled={mutation.loading}>
          <PersonPicker
            label={fields('fields.personId')}
            required
            value={draft.personId}
            valueName={draft.personName}
            onChange={(personId, personName) => change({ personId, personName, assignmentId: '' })}
          />
          {draft.personId ? (
            <AssignmentPicker
              personId={draft.personId}
              required
              value={draft.assignmentId}
              onChange={(assignmentId) => change({ assignmentId })}
            />
          ) : null}
          <FormField label={fields('fields.title')} required>
            <input
              required
              maxLength={200}
              value={draft.title}
              onChange={(event) => change({ title: event.target.value })}
            />
          </FormField>
          <div className="cq-grid-2">
            <FormField label={fields('fields.expiresAt')}>
              <input
                type="date"
                value={draft.expires}
                onChange={(event) => change({ expires: event.target.value })}
              />
            </FormField>
            <FormField label={fields('fields.retainUntil')}>
              <input
                type="date"
                value={draft.retain}
                onChange={(event) => change({ retain: event.target.value })}
              />
            </FormField>
          </div>
          <button type="submit">{t('create')}</button>
        </fieldset>
      </form>
      <StatusBanner
        message={mutation.message ? t('created') : null}
        error={invalid ? fields('invalid') : mutation.error}
      />
    </details>
  );
}
