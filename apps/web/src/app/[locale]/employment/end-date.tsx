'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { EmploymentAssignmentRecordSchema, type EmploymentAssignment } from '@cueq/contracts';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { FormField } from '../../../components/FormField';
import { StatusBanner } from '../../../components/StatusBanner';
import { useNativeMutation } from '../../../shared/native-hr/use-native-resource';
import { ConflictList } from './record-notes';

export function endDatePayload(
  assignment: Pick<EmploymentAssignment, 'updatedAt'>,
  day: string,
  reason: string,
) {
  return {
    employmentEndDate: day ? `${day}T00:00:00.000Z` : null,
    reason,
    expectedUpdatedAt: assignment.updatedAt,
  };
}

export function EndDate({
  assignment,
  after,
}: {
  assignment: EmploymentAssignment;
  after: () => Promise<unknown>;
}) {
  const t = useTranslations('pages.employment');
  const common = useTranslations('pages.nativeHr');
  const mutation = useNativeMutation();
  const current = assignment.employmentEndDate?.slice(0, 10) ?? '';
  const [day, setDay] = useState<string | null>(null);
  return (
    <div>
      <button type="button" className="cq-btn-secondary" onClick={() => setDay(current)}>
        {t('changeEndDate')}
      </button>
      <StatusBanner error={mutation.error} message={mutation.message ? t('endDateSaved') : null} />
      {mutation.conflicts.length ? <ConflictList records={mutation.conflicts} /> : null}
      {day !== null ? (
        <ConfirmDialog
          title={t('endDateTitle', { name: assignment.label })}
          confirmLabel={t('changeEndDate')}
          reason={{ label: common('fields.reason'), minLength: 1 }}
          onClose={() => setDay(null)}
          onConfirm={(reason) =>
            mutation.save(
              `/v1/employment/assignments/${assignment.id}/end-date`,
              endDatePayload(assignment, day, reason),
              EmploymentAssignmentRecordSchema,
              after,
            )
          }
        >
          <p>{t('endDateEffect')}</p>
          <FormField label={common('fields.employmentEndDate')} hint={t('endDateHint')}>
            <input type="date" value={day} onChange={(event) => setDay(event.target.value)} />
          </FormField>
        </ConfirmDialog>
      ) : null}
    </div>
  );
}
