'use client';

import { useTranslations } from 'next-intl';
import { NamedEmploymentAssignmentPageSchema } from '@cueq/contracts';
import { ListPicker } from './list-picker';

/** The appointments of one person, by their names. */
export function AssignmentPicker({
  personId,
  value,
  onChange,
  required = false,
}: {
  personId: string;
  value: string;
  onChange: (value: string) => void;
  required?: boolean;
}) {
  const t = useTranslations('pages.nativeHr');
  return (
    <ListPicker
      key={personId}
      label={t('fields.assignmentId')}
      path={`/v1/employment/assignments?personId=${encodeURIComponent(personId)}`}
      schema={NamedEmploymentAssignmentPageSchema}
      nameOf={(assignment) => assignment.label}
      value={value}
      onChange={onChange}
      required={required}
    />
  );
}
