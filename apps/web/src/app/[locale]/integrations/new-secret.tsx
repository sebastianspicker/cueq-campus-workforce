'use client';

import { useState } from 'react';
import type { useTranslations } from 'next-intl';

type TranslationFn = ReturnType<typeof useTranslations>;
export type Secret = { name: string; value: string };

/** The only time the secret can be read; it is kept nowhere but on this screen. */
export function NewSecret({
  t,
  secret,
  onClose,
}: {
  t: TranslationFn;
  secret: Secret;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState<'copied' | 'copyFailed' | null>(null);
  return (
    <div className="cq-notice" role="status">
      <p>{t('secretFor', { name: secret.name })}</p>
      <p>
        <code className="cq-mono">{secret.value}</code>
      </p>
      <div className="cq-inline-actions">
        <button
          type="button"
          onClick={() =>
            void navigator.clipboard.writeText(secret.value).then(
              () => setCopied('copied'),
              () => setCopied('copyFailed'),
            )
          }
        >
          {t('copy')}
        </button>
        <button type="button" className="cq-btn-secondary" onClick={onClose}>
          {t('secretStored')}
        </button>
      </div>
      {copied ? <p>{t(copied)}</p> : null}
    </div>
  );
}
