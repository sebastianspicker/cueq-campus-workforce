'use client';

import { useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { FormField } from '../../../components/FormField';
import { PageShell } from '../../../components/PageShell';
import { StatusBanner } from '../../../components/StatusBanner';
import { useApiContext } from '../../../platform/http/api-context';
import {
  applyThemePreference,
  DEFAULT_PAGE_SIZE,
  PAGE_SIZE_PREFERENCE_SLOT,
  setStoredPreference,
  THEME_PREFERENCE_SLOT,
  useStoredPreference,
} from '../../../platform/browser/preferences';

export default function SettingsPage() {
  const t = useTranslations('pages.settings');
  const { apiBaseUrl, setApiBaseUrl, token, setToken } = useApiContext();
  const [draftUrl, setDraftUrl] = useState(apiBaseUrl);
  const [draftToken, setDraftToken] = useState(token);
  const theme = useStoredPreference(THEME_PREFERENCE_SLOT, 'system');
  const pageSize = useStoredPreference(PAGE_SIZE_PREFERENCE_SLOT, DEFAULT_PAGE_SIZE);
  const [message, setMessage] = useState<string | null>(null);

  function connect(event: FormEvent) {
    event.preventDefault();
    // A new address drops the token, so the address comes first.
    setApiBaseUrl(draftUrl);
    setToken(draftToken.trim());
    setMessage(t('connected'));
  }

  return (
    <PageShell title={t('title')} description={t('description')}>
      <StatusBanner message={message} />
      <section aria-labelledby="connection-title">
        <h2 id="connection-title">{t('connectionTitle')}</h2>
        <form onSubmit={connect}>
          <div className="cq-grid-2">
            <FormField label={t('tokenLabel')} hint={t('tokenHint')}>
              <input
                type="password"
                value={draftToken}
                onChange={(event) => setDraftToken(event.target.value)}
                autoComplete="off"
              />
            </FormField>
            <FormField label={t('apiBaseLabel')} hint={t('apiBaseHint')}>
              <input
                value={draftUrl}
                onChange={(event) => setDraftUrl(event.target.value)}
                autoComplete="off"
              />
            </FormField>
          </div>
          <button type="submit" className="cq-space-top-sm">
            {t('connect')}
          </button>
        </form>
      </section>

      <section aria-labelledby="preferences-title">
        <h2 id="preferences-title">{t('preferencesTitle')}</h2>
        <div className="cq-grid-3">
          <FormField label={t('themeLabel')}>
            <select
              value={theme}
              onChange={(event) => {
                setStoredPreference(THEME_PREFERENCE_SLOT, event.target.value);
                applyThemePreference(event.target.value);
              }}
            >
              <option value="system">{t('themeSystem')}</option>
              <option value="light">{t('themeLight')}</option>
              <option value="dark">{t('themeDark')}</option>
            </select>
          </FormField>
          <FormField label={t('pageSizeLabel')}>
            <select
              value={pageSize}
              onChange={(event) =>
                setStoredPreference(PAGE_SIZE_PREFERENCE_SLOT, event.target.value)
              }
            >
              {['10', '20', '50', '100'].map((size) => (
                <option key={size}>{size}</option>
              ))}
            </select>
          </FormField>
        </div>
      </section>
    </PageShell>
  );
}
