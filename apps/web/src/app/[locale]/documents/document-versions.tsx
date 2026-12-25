'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import {
  DocumentAcknowledgementSchema,
  PersonnelDocumentVersionPageSchema,
  type PersonnelDocumentDetail,
  type PersonnelDocumentVersion,
} from '@cueq/contracts';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { StatusBanner } from '../../../components/StatusBanner';
import { NativePanel } from '../../../shared/native-hr/native-panels';
import { useMe } from '../../../shared/native-hr/use-me';
import {
  useNativeCollection,
  useNativeMutation,
} from '../../../shared/native-hr/use-native-resource';
import { formatDateTime } from '../../../shared/time/format';
import { fileSize } from './document-logic';
import { useDocumentDownload } from './use-document-download';

export function VersionList({
  versions,
  onDownload,
  onAcknowledge,
}: {
  versions: PersonnelDocumentVersion[];
  onDownload: (version: PersonnelDocumentVersion) => void;
  /** Only given to the person the document is about. */
  onAcknowledge?: (version: PersonnelDocumentVersion) => void;
}) {
  const t = useTranslations('pages.documents');
  const locale = useLocale();
  const at = (value: string) => formatDateTime(value, locale);
  return (
    <ul className="cq-list-stack">
      {versions.map((version) => (
        <li key={version.id} className="cq-list-item">
          <strong>{t('version', { number: version.version })}</strong>
          <p>
            {t('uploaded', {
              at: at(version.createdAt),
              size: fileSize(version.sizeBytes, locale),
            })}
          </p>
          {version.acknowledgedAt ? (
            <p>{t('acknowledgedByYou', { at: at(version.acknowledgedAt) })}</p>
          ) : null}
          {version.subjectAcknowledgedAt === undefined ? null : (
            <p>
              {version.subjectAcknowledgedAt
                ? t('acknowledgedBySubject', { at: at(version.subjectAcknowledgedAt) })
                : t('notAcknowledged')}
            </p>
          )}
          <div className="cq-inline-actions">
            <button type="button" className="cq-btn-secondary" onClick={() => onDownload(version)}>
              {t('download', { number: version.version })}
            </button>
            {onAcknowledge && !version.acknowledgedAt ? (
              <button type="button" onClick={() => onAcknowledge(version)}>
                {t('acknowledge', { number: version.version })}
              </button>
            ) : null}
          </div>
        </li>
      ))}
    </ul>
  );
}

export function DocumentVersions({ document }: { document: PersonnelDocumentDetail }) {
  const t = useTranslations('pages.documents');
  const me = useMe();
  const resource = useNativeCollection(
    `/v1/documents/${document.id}/versions`,
    PersonnelDocumentVersionPageSchema,
  );
  const download = useDocumentDownload();
  const mutation = useNativeMutation();
  const [acknowledging, setAcknowledging] = useState<PersonnelDocumentVersion | null>(null);
  const concerned = document.personId === me.id && me.can('documents.acknowledge');
  return (
    <NativePanel
      title="versions"
      phase={resource.phase}
      refreshing={resource.refreshing}
      error={resource.error}
      reload={resource.load}
      more={resource.data?.nextCursor ? resource.more : undefined}
    >
      {resource.data?.items.length ? (
        <VersionList
          versions={resource.data.items}
          onDownload={(version) => void download.download(document.title, version)}
          onAcknowledge={concerned && !document.withdrawnAt ? setAcknowledging : undefined}
        />
      ) : (
        <p>{t('noVersions')}</p>
      )}
      <StatusBanner
        error={download.error ?? mutation.error}
        message={mutation.message ? t('acknowledged') : null}
      />
      {acknowledging ? (
        <ConfirmDialog
          title={t('acknowledgeTitle', {
            title: document.title,
            number: acknowledging.version,
          })}
          confirmLabel={t('acknowledge', { number: acknowledging.version })}
          onClose={() => setAcknowledging(null)}
          onConfirm={() =>
            mutation.save(
              `/v1/documents/${document.id}/versions/${acknowledging.id}/acknowledgements`,
              {},
              DocumentAcknowledgementSchema,
              resource.load,
            )
          }
        >
          <p>{t('acknowledgeEffect')}</p>
        </ConfirmDialog>
      ) : null}
    </NativePanel>
  );
}
