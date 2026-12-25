'use client';

import { useState } from 'react';
import {
  CreateProjectMembershipSchema,
  EmploymentAssignmentPageSchema,
  ProjectMembershipPageSchema,
  ProjectMembershipSchema,
  type ProjectMembership,
} from '@cueq/contracts';
import type { useTranslations } from 'next-intl';
import { useLocale } from 'next-intl';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { FormField } from '../../../components/FormField';
import { StatusBanner } from '../../../components/StatusBanner';
import { ListPicker } from '../../../shared/native-hr/list-picker';
import { PersonPicker } from '../../../shared/native-hr/person-picker';
import { ResourceSection } from '../../../shared/native-hr/resource-section';
import {
  useNativeCollection,
  useNativeMutation,
} from '../../../shared/native-hr/use-native-resource';
import { formatDay } from '../../../shared/time/format';
import { canEndMembership, membershipDays, membershipInterval } from './project-logic';

type TranslationFn = ReturnType<typeof useTranslations>;

export function ProjectMembers({
  t,
  projectId,
  manage,
}: {
  t: TranslationFn;
  projectId: string;
  manage: boolean;
}) {
  const members = useNativeCollection(
    `/v1/projects/${projectId}/memberships`,
    ProjectMembershipPageSchema,
  );
  return (
    <ResourceSection
      title={t('members')}
      resource={members}
      empty={!members.data?.items.length && t('noMembers')}
    >
      {members.data?.items.length ? (
        <MemberTable
          t={t}
          projectId={projectId}
          members={members.data.items}
          manage={manage}
          after={members.load}
        />
      ) : null}
      {manage ? <AddMember t={t} projectId={projectId} after={members.load} /> : null}
    </ResourceSection>
  );
}

function MemberTable({
  t,
  projectId,
  members,
  manage,
  after,
}: {
  t: TranslationFn;
  projectId: string;
  members: ProjectMembership[];
  manage: boolean;
  after: () => Promise<unknown>;
}) {
  const locale = useLocale();
  const mutation = useNativeMutation();
  const [ending, setEnding] = useState<ProjectMembership | null>(null);
  return (
    <>
      <StatusBanner error={mutation.error} message={mutation.message ? t('ended') : null} />
      <div className="cq-table-scroll">
        <table className="cq-data-table">
          <thead>
            <tr>
              <th scope="col">{t('person')}</th>
              <th scope="col">{t('appointment')}</th>
              <th scope="col">{t('firstDay')}</th>
              <th scope="col">{t('lastDay')}</th>
              <th scope="col">
                <span className="cq-sr-only">{t('endMembership')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {members.map((member) => {
              const days = membershipDays(member);
              return (
                <tr key={member.id}>
                  <th scope="row">{member.personName}</th>
                  <td>{member.assignmentLabel}</td>
                  <td>{formatDay(days.first, locale)}</td>
                  <td>{days.last ? formatDay(days.last, locale) : t('openEnd')}</td>
                  <td>
                    {manage && canEndMembership(member) ? (
                      <button
                        type="button"
                        className="cq-btn-link"
                        aria-label={t('endMembershipOf', { name: member.personName ?? '' })}
                        onClick={() => setEnding(member)}
                      >
                        {t('endMembership')}
                      </button>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {ending ? (
        <ConfirmDialog
          title={t('endTitle', { name: ending.personName ?? '' })}
          confirmLabel={t('endMembership')}
          onClose={() => setEnding(null)}
          onConfirm={() =>
            mutation.save(
              `/v1/projects/${projectId}/memberships/${ending.id}/end`,
              {},
              ProjectMembershipSchema,
              after,
            )
          }
        >
          <p>{t('endEffect')}</p>
        </ConfirmDialog>
      ) : null}
    </>
  );
}

const EMPTY = { personId: '', assignmentId: '', first: '', last: '' };

function AddMember({
  t,
  projectId,
  after,
}: {
  t: TranslationFn;
  projectId: string;
  after: () => Promise<unknown>;
}) {
  const mutation = useNativeMutation();
  const [draft, setDraft] = useState(EMPTY);
  const set = (values: Partial<typeof EMPTY>) => setDraft((old) => ({ ...old, ...values }));
  const complete = draft.personId && draft.assignmentId && draft.first;
  return (
    <details>
      <summary>{t('addMember')}</summary>
      <form
        className="cq-form-stack"
        onSubmit={(event) => {
          event.preventDefault();
          const body = CreateProjectMembershipSchema.safeParse({
            personId: draft.personId,
            assignmentId: draft.assignmentId,
            ...membershipInterval(draft.first, draft.last),
          });
          if (body.success)
            void mutation.save(
              `/v1/projects/${projectId}/memberships`,
              body.data,
              ProjectMembershipSchema,
              async () => {
                setDraft(EMPTY);
                await after();
              },
            );
        }}
      >
        <div className="cq-grid-2">
          <PersonPicker
            label={t('person')}
            required
            value={draft.personId}
            onChange={(personId) => set({ personId, assignmentId: '' })}
          />
          {draft.personId ? (
            <ListPicker
              key={draft.personId}
              label={t('appointment')}
              required
              path={`/v1/employment/assignments?personId=${draft.personId}`}
              schema={EmploymentAssignmentPageSchema}
              nameOf={(assignment) => assignment.label}
              value={draft.assignmentId}
              onChange={(assignmentId) => set({ assignmentId })}
            />
          ) : null}
          <FormField label={t('firstDay')} required>
            <input
              type="date"
              required
              value={draft.first}
              onChange={(event) => set({ first: event.target.value })}
            />
          </FormField>
          <FormField label={t('lastDay')} hint={t('lastDayHint')}>
            <input
              type="date"
              min={draft.first || undefined}
              value={draft.last}
              onChange={(event) => set({ last: event.target.value })}
            />
          </FormField>
        </div>
        <button type="submit" disabled={mutation.loading || !complete}>
          {t('addMember')}
        </button>
      </form>
      <StatusBanner error={mutation.error} message={mutation.message ? t('memberAdded') : null} />
    </details>
  );
}
