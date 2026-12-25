'use client';

import { useTranslations } from 'next-intl';
import { PersonnelOrganizationPageSchema } from '@cueq/contracts';
import { ListPicker, type ListPickerProps } from './list-picker';

/** Units by name, as far as the directory is open to the caller. */
export function OrganizationPicker(
  props: Pick<
    ListPickerProps<never>,
    'value' | 'onChange' | 'required' | 'error' | 'emptyLabel' | 'idEntry'
  > & {
    label?: string;
  },
) {
  const t = useTranslations('pages.nativeHr');
  return (
    <ListPicker
      {...props}
      label={props.label ?? t('fields.organizationUnitId')}
      path="/v1/personnel/organizations"
      schema={PersonnelOrganizationPageSchema}
      nameOf={(unit) => unit.name}
    />
  );
}
