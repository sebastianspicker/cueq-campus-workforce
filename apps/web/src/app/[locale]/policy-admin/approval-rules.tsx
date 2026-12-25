'use client';

import { useState, type FormEvent } from 'react';
import {
  WORKFLOW_APPROVER_ROLES,
  WorkflowPolicyHistorySchema,
  WorkflowPolicyListSchema,
  WorkflowPolicySchema,
  WorkflowTypeSchema,
  type WorkflowPolicy,
  type WorkflowType,
} from '@cueq/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { FormField } from '../../../components/FormField';
import { SectionCard } from '../../../components/SectionCard';
import { StatusBanner } from '../../../components/StatusBanner';
import {
  useNativeMutation,
  useNativeResource,
} from '../../../shared/native-hr/use-native-resource';
import { formatDateTime, formatDay } from '../../../shared/time/format';

type TranslationFn = ReturnType<typeof useTranslations>;

/** How long a request waits before it goes on, and to whom, per kind of request. */
export function ApprovalRules({ t }: { t: TranslationFn }) {
  const locale = useLocale();
  const tRoles = useTranslations('app.roles');
  const { data, phase, error, load } = useNativeResource(
    '/v1/workflows/policies',
    WorkflowPolicyListSchema,
  );
  const mutation = useNativeMutation();
  const [editing, setEditing] = useState<WorkflowType | null>(null);
  const policyOf = (type: WorkflowType) => data?.find((policy) => policy.type === type) ?? null;
  return (
    <SectionCard>
      <h2>{t('approvalTitle')}</h2>
      <p>{t('approvalIntro')}</p>
      {phase === 'loading' ? <p role="status">{t('loading')}</p> : null}
      <StatusBanner error={error ?? mutation.error} message={mutation.message} />
      {data ? (
        <div className="cq-table-scroll">
          <table className="cq-data-table">
            <thead>
              <tr>
                <th scope="col">{t('requestType')}</th>
                <th scope="col">{t('deadline')}</th>
                <th scope="col">{t('thenTo')}</th>
                <th scope="col">{t('since')}</th>
                <th scope="col">
                  <span className="cq-sr-only">{t('change')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {WorkflowTypeSchema.options.map((type) => {
                const policy = policyOf(type);
                return (
                  <tr key={type}>
                    <th scope="row">{t(`types.${type}`)}</th>
                    <td>
                      {policy ? t('hours', { count: policy.escalationDeadlineHours }) : t('notSet')}
                    </td>
                    <td>{policy?.escalationRoles.map((role) => tRoles(role)).join(', ')}</td>
                    <td>{policy ? formatDay(policy.activeFrom, locale) : null}</td>
                    <td>
                      <button
                        type="button"
                        className="cq-btn-link"
                        aria-expanded={editing === type}
                        onClick={() => setEditing(editing === type ? null : type)}
                      >
                        {t('change')}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
      {data && editing ? (
        <ApprovalRuleForm
          key={`${editing}:${policyOf(editing)?.id ?? 'new'}`}
          t={t}
          type={editing}
          policy={policyOf(editing)}
          saving={mutation.loading}
          onCancel={() => setEditing(null)}
          onSave={async (body) => {
            await mutation.send(
              `/v1/workflows/policies/${editing}`,
              { method: 'PUT', body: JSON.stringify(body) },
              WorkflowPolicySchema,
              () => load(),
            );
          }}
        />
      ) : null}
    </SectionCard>
  );
}

export function ApprovalRuleForm({
  t,
  type,
  policy,
  saving,
  onCancel,
  onSave,
}: {
  t: TranslationFn;
  type: WorkflowType;
  policy: WorkflowPolicy | null;
  saving: boolean;
  onCancel: () => void;
  onSave: (body: unknown) => Promise<void>;
}) {
  const tRoles = useTranslations('app.roles');
  const [hours, setHours] = useState(policy ? String(policy.escalationDeadlineHours) : '');
  const [depth, setDepth] = useState(String(policy?.maxDelegationDepth ?? 5));
  const [roles, setRoles] = useState<string[]>(policy?.escalationRoles ?? []);
  const allowed = WORKFLOW_APPROVER_ROLES[type];
  const next = {
    escalationDeadlineHours: Number(hours),
    escalationRoles: allowed.filter((role) => roles.includes(role)),
    maxDelegationDepth: Number(depth),
  };
  const unchanged =
    policy?.escalationDeadlineHours === next.escalationDeadlineHours &&
    policy.maxDelegationDepth === next.maxDelegationDepth &&
    [...policy.escalationRoles].sort().join() === [...next.escalationRoles].sort().join();

  function submit(event: FormEvent) {
    event.preventDefault();
    void onSave({ ...next, expectedPolicyId: policy?.id ?? null });
  }

  return (
    <form className="cq-form-stack cq-space-top-lg" onSubmit={submit}>
      <h3>{t('changeRule', { type: t(`types.${type}`) })}</h3>
      <div className="cq-grid-3">
        <FormField label={t('deadlineHours')} hint={t('deadlineHint')} required>
          <input
            type="number"
            required
            min={1}
            max={8760}
            value={hours}
            onChange={(event) => setHours(event.target.value)}
          />
        </FormField>
        <FormField label={t('delegationDepth')} hint={t('delegationDepthHint')} required>
          <input
            type="number"
            required
            min={1}
            max={10}
            value={depth}
            onChange={(event) => setDepth(event.target.value)}
          />
        </FormField>
      </div>
      <fieldset className="cq-choices">
        <legend className="cq-form-label">{t('thenTo')}</legend>
        {allowed.map((role) => (
          <label key={role} className="cq-checkbox-field">
            <input
              type="checkbox"
              checked={roles.includes(role)}
              onChange={(event) =>
                setRoles((old) =>
                  event.target.checked ? [...old, role] : old.filter((entry) => entry !== role),
                )
              }
            />
            {tRoles(role)}
          </label>
        ))}
      </fieldset>
      <div className="cq-inline-actions">
        <button type="submit" disabled={saving || unchanged || next.escalationRoles.length === 0}>
          {saving ? t('saving') : t('saveRule')}
        </button>
        <button type="button" className="cq-btn-secondary" onClick={onCancel}>
          {t('close')}
        </button>
      </div>
      <EarlierRules t={t} type={type} />
    </form>
  );
}

function EarlierRules({ t, type }: { t: TranslationFn; type: WorkflowType }) {
  const locale = useLocale();
  const tRoles = useTranslations('app.roles');
  const { data } = useNativeResource(
    `/v1/workflows/policies/${type}/history`,
    WorkflowPolicyHistorySchema,
  );
  const earlier = data?.entries.filter((entry) => entry.activeTo) ?? [];
  if (!earlier.length) return null;
  return (
    <details>
      <summary>{t('earlier', { count: earlier.length })}</summary>
      <ul>
        {earlier.map((entry) => (
          <li key={entry.id}>
            {t('earlierRule', {
              until: formatDateTime(entry.activeTo ?? entry.activeFrom, locale),
              hours: entry.escalationDeadlineHours,
              roles: entry.escalationRoles.map((role) => tRoles(role)).join(', '),
            })}
          </li>
        ))}
      </ul>
    </details>
  );
}
