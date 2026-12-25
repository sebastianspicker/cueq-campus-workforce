'use client';

import { useTranslations } from 'next-intl';
import { WorkflowDelegationRuleSchema } from '@cueq/contracts';
import { ResourceSection } from '../../../shared/native-hr/resource-section';
import { useNativeResource } from '../../../shared/native-hr/use-native-resource';
import { SubstituteForm } from './substitute-form';
import { SubstituteList } from './substitute-list';
import { substitutions } from './substitute-logic';

const RuleListSchema = WorkflowDelegationRuleSchema.array();

/** `ownerId` is set for people who keep only their own substitute. */
export function Substitutes({ ownerId }: { ownerId: string | null }) {
  const t = useTranslations('pages.substitutes');
  const rules = useNativeResource('/v1/workflows/delegations', RuleListSchema);
  const entries = substitutions(rules.data ?? [], new Date());
  return (
    <>
      <ResourceSection title={t('list')} resource={rules} empty={!entries.length && t('empty')}>
        <SubstituteList entries={entries} reload={rules.load} />
      </ResourceSection>
      <SubstituteForm ownerId={ownerId} reload={rules.load} />
    </>
  );
}
