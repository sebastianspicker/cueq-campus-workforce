'use client';

import { useLocale, useTranslations } from 'next-intl';
import { PersonnelDocumentDetailSchema } from '@cueq/contracts';
import { DetailHeading } from '../../../shared/native-hr/detail-heading';
import { NativePanel } from '../../../shared/native-hr/native-panels';
import { useMe } from '../../../shared/native-hr/use-me';
import { useNativeResource } from '../../../shared/native-hr/use-native-resource';
import { formatDay } from '../../../shared/time/format';
import { DocumentManage } from './document-manage';
import { DocumentVersions } from './document-versions';

export function DocumentDetail({
  documentId,
  after,
}: {
  documentId: string;
  after: () => Promise<unknown>;
}) {
  const t = useTranslations('pages.documents');
  const me = useMe();
  const locale = useLocale();
  const resource = useNativeResource(`/v1/documents/${documentId}`, PersonnelDocumentDetailSchema);
  const document = resource.data;
  return (
    <NativePanel
      title="documentDetail"
      phase={resource.phase}
      refreshing={resource.refreshing}
      error={resource.error}
      reload={resource.load}
    >
      {document ? (
        <>
          <DetailHeading>{document.title}</DetailHeading>
          <p>{`${document.personName}, ${document.assignmentLabel}`}</p>
          {document.withdrawnAt ? (
            <p className="cq-notice">
              {t('withdrawnOn', {
                day: formatDay(document.withdrawnAt, locale),
                reason: document.withdrawnReason ?? '',
              })}
            </p>
          ) : null}
          <DocumentVersions key={document.latestVersion} document={document} />
          {me.can('documents.manage') ? (
            <DocumentManage
              document={document}
              after={() => Promise.all([resource.load(), after()])}
            />
          ) : null}
        </>
      ) : null}
    </NativePanel>
  );
}
