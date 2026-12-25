'use client';

import { useState } from 'react';
import { TaskGroupPageSchema, TaskGroupSchema } from '@cueq/contracts';
import type { useTranslations } from 'next-intl';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { FormField } from '../../../components/FormField';
import { StatusBanner } from '../../../components/StatusBanner';
import { PersonPicker } from '../../../shared/native-hr/person-picker';
import { ResourceSection } from '../../../shared/native-hr/resource-section';
import {
  useNativeCollection,
  useNativeMutation,
} from '../../../shared/native-hr/use-native-resource';

type TranslationFn = ReturnType<typeof useTranslations>;
type Group = (typeof TaskGroupPageSchema)['_output']['items'][number];
type Member = { id: string; name: string };

export function Groups({ t }: { t: TranslationFn }) {
  const groups = useNativeCollection('/v1/lifecycle/groups', TaskGroupPageSchema);
  return (
    <ResourceSection
      title={t('groups')}
      resource={groups}
      empty={!groups.data?.items.length && t('noGroups')}
    >
      <ul className="cq-list-stack">
        {groups.data?.items.map((group) => (
          <GroupItem key={group.id} t={t} group={group} after={groups.load} />
        ))}
      </ul>
      <NewGroup t={t} after={groups.load} />
    </ResourceSection>
  );
}

function GroupItem({
  t,
  group,
  after,
}: {
  t: TranslationFn;
  group: Group;
  after: () => Promise<unknown>;
}) {
  const mutation = useNativeMutation();
  const [adding, setAdding] = useState('');
  const [removing, setRemoving] = useState<Member | null>(null);
  const change = (values: { addPersonIds?: string[]; removePersonIds?: string[] }) =>
    mutation.send(
      `/v1/lifecycle/groups/${group.id}/members`,
      { method: 'PATCH', body: JSON.stringify(values) },
      TaskGroupSchema,
      after,
    );
  return (
    <li className="cq-list-item">
      <h3>{group.name}</h3>
      <ul>
        {group.personIds.map((id, index) => {
          const name = group.personNames?.[index] ?? '';
          return (
            <li key={id}>
              {name}{' '}
              {group.personIds.length > 1 ? (
                <button
                  type="button"
                  className="cq-btn-link"
                  aria-label={t('removeMemberNamed', { name, group: group.name })}
                  onClick={() => setRemoving({ id, name })}
                >
                  {t('removeMember')}
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
      <details>
        <summary>{t('addToGroup', { group: group.name })}</summary>
        <PersonPicker label={t('person')} value={adding} onChange={(id) => setAdding(id)} />
        <button
          type="button"
          disabled={!adding || mutation.loading}
          onClick={() => {
            void change({ addPersonIds: [adding] });
            setAdding('');
          }}
        >
          {t('addMember')}
        </button>
      </details>
      <StatusBanner error={mutation.error} message={mutation.message ? t('groupSaved') : null} />
      {removing ? (
        <ConfirmDialog
          title={t('removeTitle', { name: removing.name, group: group.name })}
          confirmLabel={t('removeMember')}
          onClose={() => setRemoving(null)}
          onConfirm={() => change({ removePersonIds: [removing.id] })}
        >
          <p>{t('removeEffect')}</p>
        </ConfirmDialog>
      ) : null}
    </li>
  );
}

function NewGroup({ t, after }: { t: TranslationFn; after: () => Promise<unknown> }) {
  const mutation = useNativeMutation();
  const [name, setName] = useState('');
  const [members, setMembers] = useState<Member[]>([]);
  return (
    <details>
      <summary>{t('newGroup')}</summary>
      <form
        className="cq-form-stack"
        onSubmit={(event) => {
          event.preventDefault();
          void mutation.save(
            '/v1/lifecycle/groups',
            { name: name.trim(), personIds: members.map((member) => member.id) },
            TaskGroupSchema,
            async () => {
              setName('');
              setMembers([]);
              await after();
            },
          );
        }}
      >
        <FormField label={t('groupName')} required>
          <input
            required
            maxLength={200}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </FormField>
        <PersonPicker
          label={t('addMember')}
          value=""
          onChange={(id, person) =>
            setMembers((old) =>
              !id || old.some((member) => member.id === id) ? old : [...old, { id, name: person }],
            )
          }
        />
        <ul aria-label={t('chosenMembers')}>
          {members.map((member) => (
            <li key={member.id}>
              {member.name}{' '}
              <button
                type="button"
                className="cq-btn-link"
                aria-label={t('dropNamed', { name: member.name })}
                onClick={() => setMembers((old) => old.filter((entry) => entry.id !== member.id))}
              >
                {t('removeMember')}
              </button>
            </li>
          ))}
        </ul>
        <button type="submit" disabled={mutation.loading || !members.length}>
          {t('createGroup')}
        </button>
      </form>
      <StatusBanner error={mutation.error} message={mutation.message ? t('groupSaved') : null} />
    </details>
  );
}
