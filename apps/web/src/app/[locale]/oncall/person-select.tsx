'use client';

import { OnCallPeopleSchema } from '@cueq/contracts';
import { useTranslations } from 'next-intl';
import { FormField } from '../../../components/FormField';
import { PickerStatus } from '../../../shared/native-hr/picker-status';
import { useNativeResource } from '../../../shared/native-hr/use-native-resource';
import { candidateName, type Candidate } from './oncall-model';

/** The people of a unit; the value is the appointment, which names the person too. */
export function PersonSelect({
  unitId,
  value,
  onChange,
}: {
  unitId: string;
  value: string;
  onChange: (candidate: Candidate | undefined) => void;
}) {
  const t = useTranslations('pages.oncall');
  const people = useNativeResource(
    `/v1/oncall/people?organizationUnitId=${encodeURIComponent(unitId)}`,
    OnCallPeopleSchema,
  );
  const items = people.data?.items ?? [];
  return (
    <div>
      <FormField label={t('person')} required>
        <select
          required
          value={value}
          onChange={(event) =>
            onChange(items.find((item) => item.assignmentId === event.target.value))
          }
        >
          <option value="">{t('choose')}</option>
          {items.map((item) => (
            <option key={item.assignmentId} value={item.assignmentId}>
              {candidateName(item, items)}
            </option>
          ))}
        </select>
      </FormField>
      <PickerStatus
        phase={people.phase}
        empty={people.data !== null && !items.length}
        onReload={people.load}
      />
    </div>
  );
}
