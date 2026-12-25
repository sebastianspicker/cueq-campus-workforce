'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { EmploymentGroupSchema } from '@cueq/contracts';
import { StatusBanner } from '../../../components/StatusBanner';
import { useNativeMutation } from '../../../shared/native-hr/use-native-resource';
import { EMPTY_GROUP, groupRequest, type GroupDraft } from './leave-group-draft';
import { GroupFields, RuleFields } from './leave-group-fields';

export function LeaveGroupForm({ after }: { after: () => Promise<unknown> }) {
  const t = useTranslations('pages.employment.group');
  const mutation = useNativeMutation();
  const [draft, setDraft] = useState<GroupDraft>(EMPTY_GROUP);
  const change = (part: Partial<GroupDraft>) => setDraft((old) => ({ ...old, ...part }));
  return (
    <form
      className="cq-native-form"
      onSubmit={(event) => {
        event.preventDefault();
        void mutation.save(
          '/v1/employment/groups',
          groupRequest(draft),
          EmploymentGroupSchema,
          async () => {
            setDraft(EMPTY_GROUP);
            await after();
          },
        );
      }}
    >
      <fieldset disabled={mutation.loading}>
        <GroupFields draft={draft} change={change} />
        <RuleFields draft={draft} change={change} />
        <button type="submit">{t('create')}</button>
      </fieldset>
      <StatusBanner error={mutation.error} message={mutation.message ? t('created') : null} />
    </form>
  );
}
