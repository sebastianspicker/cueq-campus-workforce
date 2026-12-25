'use client';

import { useTranslations } from 'next-intl';
import type { PersonnelReconciliationResult } from '@cueq/contracts';

export function ReconciliationResult({ result }: { result: PersonnelReconciliationResult }) {
  const t = useTranslations('pages.hrAdmin');
  const common = useTranslations('pages.nativeHr');
  const changed = result.items.filter((item) => item.status === 'APPLIED').length;
  return (
    <div role="status">
      <p>{t('imported', { total: result.items.length, changed })}</p>
      <ul>
        {result.items.map((item) => (
          <li key={item.personId}>
            {t('importedPerson', {
              name: item.personName,
              status: common(`values.${item.status}`),
              applied: item.appliedFields,
              ignored: item.ignoredFields,
            })}
          </li>
        ))}
      </ul>
    </div>
  );
}
