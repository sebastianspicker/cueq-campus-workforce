'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import {
  AppendedEmploymentTermSchema,
  CreateEmploymentTermSchema,
  NamedEmploymentTermPageSchema,
  type EmploymentAssignment,
  type EmploymentReviewItem,
} from '@cueq/contracts';
import { DetailHeading } from '../../../shared/native-hr/detail-heading';
import { NativeForm } from '../../../shared/native-hr/native-form';
import { NativePanel } from '../../../shared/native-hr/native-panels';
import { useNativeCollection } from '../../../shared/native-hr/use-native-resource';
import { EndDate } from './end-date';
import { termFields } from './employment-fields';
import { OpeningValues } from './opening-values';
import { ConflictList, ReviewList } from './record-notes';
import { TermHistory } from './term-history';

export function AppointmentDetail({
  assignment,
  manage,
  focus,
  after,
}: {
  assignment: EmploymentAssignment;
  manage: boolean;
  /** Set when the reader opened it, so that the opening is noticed. */
  focus: boolean;
  after: () => Promise<unknown>;
}) {
  const t = useTranslations('pages.employment');
  const resource = useNativeCollection(
    `/v1/employment/assignments/${assignment.id}/terms`,
    NamedEmploymentTermPageSchema,
  );
  const [review, setReview] = useState<EmploymentReviewItem[]>([]);
  const terms = resource.data?.items ?? [];
  // Rules a term carries but the form does not ask for continue into the next one.
  const latest = [...terms].sort((left, right) =>
    (left.effectiveFrom ?? '').localeCompare(right.effectiveFrom ?? ''),
  );
  const reload = () => Promise.all([resource.load(), after()]);
  return (
    <NativePanel
      title="termHistory"
      phase={resource.phase}
      refreshing={resource.refreshing}
      error={resource.error}
      reload={resource.load}
      more={resource.data?.nextCursor ? resource.more : undefined}
    >
      <DetailHeading focus={focus}>{assignment.label}</DetailHeading>
      {terms.length ? (
        <TermHistory terms={terms} onExempted={manage ? reload : undefined} />
      ) : (
        <p>{t('noTerms')}</p>
      )}
      {manage ? (
        <>
          <details>
            <summary>{t('appendTerms')}</summary>
            <p>{t('appendHint')}</p>
            <NativeForm
              path={`/v1/employment/assignments/${assignment.id}/terms`}
              fields={termFields}
              defaults={{ policyReferences: latest.at(-1)?.policyReferences ?? {} }}
              inputSchema={CreateEmploymentTermSchema}
              responseSchema={AppendedEmploymentTermSchema}
              submitLabel="employmentAppend"
              after={reload}
              onSaved={(saved) => setReview((saved as { review: EmploymentReviewItem[] }).review)}
              conflicts={(records) => <ConflictList records={records} />}
            />
            <ReviewList items={review} />
          </details>
          <div className="cq-inline-actions">
            <EndDate assignment={assignment} after={reload} />
            <OpeningValues assignment={assignment} after={reload} />
          </div>
        </>
      ) : null}
    </NativePanel>
  );
}
