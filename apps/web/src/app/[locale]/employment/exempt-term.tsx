'use client';

/** Stops asking for bookings under one term, for example for a lead whose time nobody records. */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { EmploymentTermSchema } from '@cueq/contracts';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { StatusBanner } from '../../../components/StatusBanner';
import { useNativeMutation } from '../../../shared/native-hr/use-native-resource';

export function ExemptTerm({ termId, after }: { termId: string; after: () => Promise<unknown> }) {
  const t = useTranslations('pages.employment');
  const common = useTranslations('pages.nativeHr');
  const mutation = useNativeMutation();
  const [asking, setAsking] = useState(false);
  return (
    <>
      <button type="button" className="cq-btn-link" onClick={() => setAsking(true)}>
        {t('exempt')}
      </button>
      <StatusBanner error={mutation.error} />
      {asking ? (
        <ConfirmDialog
          title={t('exemptTitle')}
          confirmLabel={t('exemptConfirm')}
          reason={{ label: common('fields.reason'), minLength: 10 }}
          onClose={() => setAsking(false)}
          onConfirm={(reason) =>
            mutation.save(
              `/v1/employment/terms/${termId}/exempt-from-recording`,
              { reason },
              EmploymentTermSchema,
              after,
            )
          }
        >
          <p>{t('exemptEffect')}</p>
        </ConfirmDialog>
      ) : null}
    </>
  );
}
