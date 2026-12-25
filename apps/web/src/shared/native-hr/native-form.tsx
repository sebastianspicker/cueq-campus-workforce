'use client';

import { useState, type ReactNode } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import type { SafeApiErrorPayload } from '@cueq/contracts';
import { formatWeekday } from '../time/format';
import { isReference, ReferenceField } from './reference-field';
import { FormField } from '../../components/FormField';
import { StatusBanner } from '../../components/StatusBanner';
import type { ApiResponseSchema } from '../../platform/http/api-client';
import { nativePayload, type NativeField } from './native-payload';
import { useNativeMutation } from './use-native-resource';

/** First problem per field, from the contract schema. */
function fieldIssues(cause: unknown): Set<string> {
  const issues = (cause as { issues?: Array<{ path?: PropertyKey[] }> } | null)?.issues ?? [];
  return new Set(issues.map((issue) => (issue.path ?? []).join('.')));
}

function fieldRequired(field: NativeField) {
  return !field.nullable && !field.optional;
}
/** ISO weekdays, Monday = 1, kept as "1,2,3". */
function Weekdays({
  value,
  onChange,
  ...linked
}: {
  value: string;
  onChange: (value: string) => void;
  'aria-label': string;
}) {
  const locale = useLocale();
  const chosen = new Set(value.split(',').filter(Boolean));
  return (
    <div {...linked} role="group" className="cq-inline-actions">
      {[1, 2, 3, 4, 5, 6, 7].map((day) => (
        <label key={day} className="cq-checkbox-field">
          <input
            type="checkbox"
            checked={chosen.has(String(day))}
            onChange={(event) => {
              if (event.target.checked) chosen.add(String(day));
              else chosen.delete(String(day));
              onChange([...chosen].sort().join(','));
            }}
          />
          {/* 2026-03-02 is a Monday. */}
          {formatWeekday(`2026-03-0${day + 1}`, locale)}
        </label>
      ))}
    </div>
  );
}
/** The control for one field; `FormField` adds the id and the description to it. */
function NativeControl({
  field,
  value,
  required,
  onChange,
  ...linked
}: {
  field: NativeField;
  value: string;
  required: boolean;
  onChange: (value: string) => void;
}) {
  const t = useTranslations('pages.nativeHr');
  if (field.options)
    return (
      <select
        {...linked}
        value={value}
        required={required}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">{t('choose')}</option>
        {field.options.map((option) => (
          <option key={option} value={option}>
            {t.has(`values.${option}`) ? t(`values.${option}`) : option}
          </option>
        ))}
      </select>
    );
  switch (field.type) {
    case 'weekdays':
      return (
        <Weekdays
          {...linked}
          aria-label={t(`fields.${field.label ?? field.key.split('.').at(-1)}`)}
          value={value}
          onChange={onChange}
        />
      );
    case 'textarea':
    case 'json':
    case 'list':
      return (
        <textarea
          {...linked}
          value={value}
          rows={3}
          required={required}
          onChange={(event) => onChange(event.target.value)}
        />
      );
    case 'checkbox':
      return (
        <input
          {...linked}
          type="checkbox"
          checked={value === 'true'}
          onChange={(event) => onChange(String(event.target.checked))}
        />
      );
    default:
      return (
        <input
          {...linked}
          type={field.type === 'numbers' ? 'text' : (field.type ?? 'text')}
          step={field.type === 'number' ? 'any' : undefined}
          value={value}
          required={required}
          onChange={(event) => onChange(event.target.value)}
          autoComplete="off"
        />
      );
  }
}

export function NativeForm({
  fields,
  path,
  inputSchema,
  responseSchema,
  after,
  defaults = {},
  submitLabel = 'save',
  onSaved,
  conflicts,
  recordConflicts,
}: {
  fields: NativeField[];
  path: string;
  inputSchema: ApiResponseSchema<unknown>;
  responseSchema: ApiResponseSchema<unknown>;
  after?: () => Promise<unknown>;
  defaults?: Record<string, unknown>;
  submitLabel?: string;
  /** Receives the answer, for screens that have more to say than "saved". */
  onSaved?: (result: unknown) => void;
  /** Names the records that stand in the way of a refused change. */
  conflicts?: (records: NonNullable<SafeApiErrorPayload['conflicts']>) => ReactNode;
  recordConflicts?: (records: NonNullable<SafeApiErrorPayload['recordConflicts']>) => ReactNode;
}) {
  const t = useTranslations('pages.nativeHr');
  const [values, setValues] = useState<Record<string, string>>({});
  const [invalid, setInvalid] = useState<Set<string> | null>(null);
  const mutation = useNativeMutation();
  return (
    <form
      className="cq-native-form"
      onSubmit={(event) => {
        event.preventDefault();
        setInvalid(null);
        try {
          const body = inputSchema.parse({ ...defaults, ...nativePayload(fields, values) });
          void mutation.save(path, body, responseSchema, after).then((result) => {
            if (result !== undefined) onSaved?.(result);
          });
        } catch (cause) {
          setInvalid(fieldIssues(cause));
        }
      }}
    >
      <fieldset disabled={mutation.loading}>
        <div className="cq-grid-2">
          {fields.map((field) => {
            const value = values[field.key] ?? field.defaultValue ?? '';
            const change = (next: string) => setValues((old) => ({ ...old, [field.key]: next }));
            const name = field.key.split('.').at(-1) ?? field.key;
            const label = t(`fields.${field.label ?? name}`);
            const error =
              invalid?.has(field.key) || mutation.refused.has(field.key) ? t('invalidField') : null;
            if (isReference(name) && !field.options)
              return (
                <ReferenceField
                  key={field.key}
                  name={name}
                  label={label}
                  value={value}
                  onChange={change}
                  required={fieldRequired(field)}
                  error={error}
                />
              );
            return (
              <FormField
                key={field.key}
                label={label}
                required={fieldRequired(field)}
                error={error}
                hint={field.hint ? t(`hints.${field.hint}`) : undefined}
              >
                <NativeControl
                  field={field}
                  value={value}
                  required={fieldRequired(field)}
                  onChange={change}
                />
              </FormField>
            );
          })}
        </div>
        <button type="submit">{mutation.loading ? t('loading') : t(submitLabel)}</button>
      </fieldset>
      <StatusBanner error={invalid ? t('invalid') : mutation.error} message={mutation.message} />
      {mutation.conflicts.length ? conflicts?.(mutation.conflicts) : null}
      {mutation.recordConflicts.length ? recordConflicts?.(mutation.recordConflicts) : null}
    </form>
  );
}
