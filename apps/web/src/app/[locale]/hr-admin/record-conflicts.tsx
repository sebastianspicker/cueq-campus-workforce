'use client';

import { useTranslations } from 'next-intl';
import type { RecordConflicts } from '../../../shared/native-hr/use-native-resource';

const REASONS = [
  'PERSON_ALREADY_BOUND',
  'EXTERNAL_RECORD_IDENTITY',
  'REVISION_CONTENT_MISMATCH',
  'STALE_SOURCE_REVISION',
];

/** Which records of a refused batch to correct, and why. */
export function RecordConflictList({ conflicts }: { conflicts: RecordConflicts }) {
  const t = useTranslations('pages.hrAdmin');
  if (!conflicts.length) return null;
  return (
    <ul>
      {conflicts.map((conflict) => (
        <li key={conflict.externalRecordId}>
          {t('recordConflict', {
            record: conflict.externalRecordId,
            reason: REASONS.includes(conflict.code)
              ? t(`recordConflictReason.${conflict.code}`, {
                  revision: conflict.currentRevision ?? t('noRevision'),
                })
              : conflict.message,
          })}
        </li>
      ))}
    </ul>
  );
}
