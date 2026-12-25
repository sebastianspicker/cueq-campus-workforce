'use client';

import type { PersonnelDocumentVersion } from '@cueq/contracts';
import { useNativeDownload } from '../../../shared/native-hr/use-native-download';
import { downloadName } from './document-logic';

export function useDocumentDownload() {
  const transfer = useNativeDownload();
  return {
    ...transfer,
    download: (title: string, version: PersonnelDocumentVersion) =>
      transfer.download(
        `/v1/documents/${version.documentId}/versions/${version.id}/content`,
        downloadName(title, version.version, version.mimeType),
      ),
  };
}
