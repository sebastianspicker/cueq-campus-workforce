'use client';

/** Hours and leave an appointment brought along when cueq was introduced. */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { EmploymentAssignmentRecordSchema, type EmploymentAssignment } from '@cueq/contracts';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { FormField } from '../../../components/FormField';
import { StatusBanner } from '../../../components/StatusBanner';
import { useNativeMutation } from '../../../shared/native-hr/use-native-resource';

interface OpeningDraft {
  hours: string;
  year: string;
  days: string;
}

type Opening = Pick<
  EmploymentAssignment,
  'openingBalanceHours' | 'openingLeaveYear' | 'openingLeaveDays' | 'updatedAt'
>;

const text = (value: number | null) => (value === null ? '' : String(value));
const number = (value: string) => (value.trim() === '' ? null : Number(value));

/** Empty means that nothing was brought along; days without a year are left to the API to refuse. */
export function openingValuesPayload(assignment: Opening, draft: OpeningDraft, reason: string) {
  return {
    openingBalanceHours: number(draft.hours),
    openingLeaveYear: number(draft.year),
    openingLeaveDays: number(draft.days),
    reason,
    expectedUpdatedAt: assignment.updatedAt,
  };
}

export function OpeningValues({
  assignment,
  after,
}: {
  assignment: EmploymentAssignment;
  after: () => Promise<unknown>;
}) {
  const t = useTranslations('pages.employment');
  const common = useTranslations('pages.nativeHr');
  const mutation = useNativeMutation();
  const [draft, setDraft] = useState<OpeningDraft | null>(null);
  const field = (key: keyof OpeningDraft) => ({
    type: 'number',
    value: draft?.[key] ?? '',
    onChange: (event: { target: { value: string } }) =>
      setDraft((old) => old && { ...old, [key]: event.target.value }),
  });
  return (
    <div>
      <button
        type="button"
        className="cq-btn-secondary"
        onClick={() =>
          setDraft({
            hours: text(assignment.openingBalanceHours),
            year: text(assignment.openingLeaveYear),
            days: text(assignment.openingLeaveDays),
          })
        }
      >
        {t('openingValues')}
      </button>
      <StatusBanner error={mutation.error} message={mutation.message ? t('openingSaved') : null} />
      {draft ? (
        <ConfirmDialog
          title={t('openingTitle', { name: assignment.label })}
          confirmLabel={t('openingSave')}
          reason={{ label: common('fields.reason'), minLength: 1 }}
          onClose={() => setDraft(null)}
          onConfirm={(reason) =>
            mutation.save(
              `/v1/employment/assignments/${assignment.id}/opening-values`,
              openingValuesPayload(assignment, draft, reason),
              EmploymentAssignmentRecordSchema,
              after,
            )
          }
        >
          <p>{t('openingEffect')}</p>
          <FormField label={common('fields.employmentOpeningHours')}>
            <input step="0.01" {...field('hours')} />
          </FormField>
          <FormField label={common('fields.employmentOpeningDays')}>
            <input step="0.5" min="0" max="366" required={draft.year !== ''} {...field('days')} />
          </FormField>
          <FormField label={common('fields.employmentOpeningYear')}>
            <input step="1" min="2000" max="2100" required={draft.days !== ''} {...field('year')} />
          </FormField>
        </ConfirmDialog>
      ) : null}
    </div>
  );
}
