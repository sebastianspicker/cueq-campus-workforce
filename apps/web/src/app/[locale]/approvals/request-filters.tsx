'use client';

import { useTranslations } from 'next-intl';
import { FormField } from '../../../components/FormField';
import { REQUEST_STATES, REQUEST_TYPES, type RequestFilter } from './request-scopes';

export function RequestFilters({
  value,
  onChange,
}: {
  value: RequestFilter;
  onChange: (value: RequestFilter) => void;
}) {
  const t = useTranslations('pages.approvals');
  const state = useTranslations('app.status');
  return (
    <div className="cq-grid-3">
      <FormField label={t('typeFilter')}>
        <select
          value={value.type}
          onChange={(event) => onChange({ ...value, type: event.target.value })}
        >
          <option value="">{t('all')}</option>
          {REQUEST_TYPES.map((type) => (
            <option key={type} value={type}>
              {t(`type.${type}`)}
            </option>
          ))}
        </select>
      </FormField>
      <FormField label={t('statusFilter')}>
        <select
          value={value.status}
          onChange={(event) => onChange({ ...value, status: event.target.value })}
        >
          <option value="">{t('all')}</option>
          {REQUEST_STATES.map((status) => (
            <option key={status} value={status}>
              {state(status)}
            </option>
          ))}
        </select>
      </FormField>
      <label className="cq-checkbox-field">
        <input
          type="checkbox"
          checked={value.overdueOnly}
          onChange={(event) => onChange({ ...value, overdueOnly: event.target.checked })}
        />
        <span>{t('overdueOnly')}</span>
      </label>
    </div>
  );
}
