'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import {
  CorrectPersonnelDocumentSchema,
  PersonnelDocumentSchema,
  PersonnelDocumentVersionSchema,
  type PersonnelDocumentDetail,
} from '@cueq/contracts';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { FormField } from '../../../components/FormField';
import { StatusBanner } from '../../../components/StatusBanner';
import { useNativeMutation } from '../../../shared/native-hr/use-native-resource';
import { dayEnd, inputDay } from './document-logic';
import { documentUploadRequest } from './document-transfer';

type Props = { document: PersonnelDocumentDetail; after: () => Promise<unknown> };

function Correct({ document, after }: Props) {
  const t = useTranslations('pages.documents');
  const fields = useTranslations('pages.nativeHr');
  const [title, setTitle] = useState(document.title);
  const [expires, setExpires] = useState(inputDay(document.expiresAt));
  const [retain, setRetain] = useState(inputDay(document.retainUntil));
  const [invalid, setInvalid] = useState(false);
  const mutation = useNativeMutation();
  return (
    <details>
      <summary>{t('correct')}</summary>
      <form
        className="cq-native-form"
        onSubmit={(event) => {
          event.preventDefault();
          const body = CorrectPersonnelDocumentSchema.safeParse({
            title,
            expiresAt: dayEnd(expires, document.expiresAt),
            retainUntil: dayEnd(retain, document.retainUntil),
            expectedUpdatedAt: document.updatedAt,
          });
          setInvalid(!body.success);
          if (body.success)
            void mutation.send(
              `/v1/documents/${document.id}`,
              { method: 'PATCH', body: JSON.stringify(body.data) },
              PersonnelDocumentSchema,
              after,
            );
        }}
      >
        <fieldset disabled={mutation.loading}>
          <FormField label={fields('fields.title')} required>
            <input
              required
              maxLength={200}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
            />
          </FormField>
          <div className="cq-grid-2">
            <FormField label={fields('fields.expiresAt')}>
              <input type="date" value={expires} onChange={(e) => setExpires(e.target.value)} />
            </FormField>
            <FormField label={fields('fields.retainUntil')}>
              <input type="date" value={retain} onChange={(e) => setRetain(e.target.value)} />
            </FormField>
          </div>
          <button type="submit">{t('correct')}</button>
        </fieldset>
      </form>
      <StatusBanner
        message={mutation.message ? t('corrected') : null}
        error={invalid ? fields('invalid') : mutation.error}
      />
    </details>
  );
}

function Upload({ document, after }: Props) {
  const t = useTranslations('pages.documents');
  const fields = useTranslations('pages.nativeHr');
  const [file, setFile] = useState<File | null>(null);
  const [round, setRound] = useState(0);
  const [invalid, setInvalid] = useState(false);
  const mutation = useNativeMutation();
  return (
    <details>
      <summary>{t('upload')}</summary>
      <form
        className="cq-native-form"
        onSubmit={(event) => {
          event.preventDefault();
          setInvalid(false);
          try {
            if (!file) throw new Error('File required');
            const request = documentUploadRequest(document.id, document.latestVersion, file);
            void mutation
              .send(request.path, request.init, PersonnelDocumentVersionSchema, after)
              .then((saved) => {
                if (!saved) return;
                setFile(null);
                setRound((value) => value + 1);
              });
          } catch {
            setInvalid(true);
          }
        }}
      >
        <fieldset disabled={mutation.loading}>
          <FormField label={fields('fields.documentFile')} hint={t('fileHint')} required>
            <input
              key={round}
              type="file"
              accept="application/pdf,image/png,image/jpeg"
              required
              onChange={(event) => {
                setInvalid(false);
                setFile(event.target.files?.[0] ?? null);
              }}
            />
          </FormField>
          <button type="submit">{mutation.loading ? fields('loading') : t('upload')}</button>
        </fieldset>
      </form>
      <StatusBanner
        message={mutation.message ? t('uploadedDone') : null}
        error={invalid ? t('invalidFile') : mutation.error}
      />
    </details>
  );
}

function Withdraw({ document, after }: Props) {
  const t = useTranslations('pages.documents');
  const fields = useTranslations('pages.nativeHr');
  const [asking, setAsking] = useState(false);
  const mutation = useNativeMutation();
  return (
    <div>
      <button type="button" className="cq-btn-danger" onClick={() => setAsking(true)}>
        {t('withdraw')}
      </button>
      <StatusBanner error={mutation.error} />
      {asking ? (
        <ConfirmDialog
          title={t('withdrawTitle', { title: document.title })}
          confirmLabel={t('withdraw')}
          danger
          reason={{ label: fields('fields.reason'), minLength: 1 }}
          onClose={() => setAsking(false)}
          onConfirm={(reason) =>
            mutation.save(
              `/v1/documents/${document.id}/withdraw`,
              { reason },
              PersonnelDocumentSchema,
              after,
            )
          }
        >
          <p>{t('withdrawEffect', { name: document.personName })}</p>
        </ConfirmDialog>
      ) : null}
    </div>
  );
}

/** Upload, correction and withdrawal; a withdrawn document only keeps its correction. */
export function DocumentManage(props: Props) {
  return (
    <>
      {props.document.withdrawnAt ? null : <Upload {...props} />}
      <Correct key={props.document.updatedAt} {...props} />
      {props.document.withdrawnAt ? null : <Withdraw {...props} />}
    </>
  );
}
