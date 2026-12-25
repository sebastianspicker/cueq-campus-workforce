'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import {
  PersonnelFieldKeySchema,
  PersonnelReconciliationResultSchema,
  ReconcilePersonnelRecordSchema,
  ReconcilePersonnelSchema,
  type PersonnelReconciliationResult,
} from '@cueq/contracts';
import { SectionCard } from '../../../components/SectionCard';
import { NativeForm } from '../../../shared/native-hr/native-form';
import { ReconciliationResult } from './reconciliation-result';
import { RecordConflictList } from './record-conflicts';

const SingleRecordSchema = {
  parse: (input: unknown) =>
    ReconcilePersonnelSchema.parse({
      records: [ReconcilePersonnelRecordSchema.parse({ fields: {}, ...(input as object) })],
    }),
};

export function SingleRecord({
  sourceId,
  after,
}: {
  sourceId: string;
  after: () => Promise<unknown>;
}) {
  const t = useTranslations('pages.hrAdmin');
  const common = useTranslations('pages.nativeHr');
  const [result, setResult] = useState<PersonnelReconciliationResult | null>(null);
  return (
    <SectionCard>
      <details>
        <summary>{common('reconcile')}</summary>
        <p>{t('recordHint')}</p>
        <NativeForm
          path={`/v1/hr/sources/${sourceId}/reconcile`}
          inputSchema={SingleRecordSchema}
          responseSchema={PersonnelReconciliationResultSchema}
          fields={[
            { key: 'personId' },
            { key: 'externalRecordId' },
            { key: 'expectedSourceRevision', nullable: true },
            { key: 'revision' },
            ...PersonnelFieldKeySchema.options.map((key) => ({
              key: `fields.${key}`,
              optional: true,
            })),
          ]}
          submitLabel="reconcile"
          after={after}
          recordConflicts={(records) => <RecordConflictList conflicts={records} />}
          onSaved={(saved) => setResult(saved as PersonnelReconciliationResult)}
        />
        {result ? <ReconciliationResult result={result} /> : null}
      </details>
    </SectionCard>
  );
}
