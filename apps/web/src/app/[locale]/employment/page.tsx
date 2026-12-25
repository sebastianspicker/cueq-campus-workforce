'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import {
  EmploymentAssignmentRecordSchema,
  NamedEmploymentAssignmentPageSchema,
  type EmploymentAssignment,
} from '@cueq/contracts';
import { PageShell } from '../../../components/PageShell';
import { SectionCard } from '../../../components/SectionCard';
import { NativeForm } from '../../../shared/native-hr/native-form';
import { NativePanel } from '../../../shared/native-hr/native-panels';
import { PersonFilter } from '../../../shared/native-hr/person-filter';
import { useDirectoryReach } from '../../../shared/native-hr/use-directory-reach';
import { useMe } from '../../../shared/native-hr/use-me';
import { useNativeCollection } from '../../../shared/native-hr/use-native-resource';
import { Absences } from './absences';
import { AppointmentDetail } from './appointment-detail';
import { AppointmentList, openedAppointment } from './appointment-list';
import { AppointmentInput, assignmentFields } from './employment-fields';
import { EmploymentConfiguration } from './employment-configuration';
import { LeaveAccount } from './leave-account';
import { TimeAccounts } from './time-accounts';

export default function EmploymentPage() {
  const t = useTranslations('pages.employment');
  const me = useMe();
  const manage = me.can('personnel.manage');
  const reach = useDirectoryReach(me.id);
  const others = manage || reach.others;
  const [person, setPerson] = useState({ id: '', name: '' });
  const [selected, setSelected] = useState<string | null>(null);
  const resource = useNativeCollection(
    `/v1/employment/assignments${person.id ? `?personId=${encodeURIComponent(person.id)}` : ''}`,
    NamedEmploymentAssignmentPageSchema,
  );
  const items = resource.data?.items ?? [];
  const assignment = openedAppointment(items, selected, me.assignmentId);
  return (
    <PageShell title={t('title')} description={t('description')}>
      {others ? (
        <PersonFilter
          label={t('whose')}
          ownHint={t('ownShown')}
          person={person}
          onChange={(next) => {
            setPerson(next);
            setSelected(null);
          }}
        />
      ) : null}
      <NativePanel
        title="appointments"
        phase={resource.phase}
        refreshing={resource.refreshing}
        error={resource.error}
        reload={resource.load}
        more={resource.data?.nextCursor ? resource.more : undefined}
      >
        <AppointmentList
          items={items}
          selected={assignment?.id ?? null}
          empty={t(manage ? 'noneManage' : 'none')}
          onSelect={setSelected}
        />
      </NativePanel>
      {assignment ? (
        <OpenAppointment
          key={assignment.id}
          assignment={assignment}
          manage={manage}
          chosen={selected !== null}
          after={resource.load}
        />
      ) : null}
      {manage ? <CreateAppointment after={resource.load} /> : null}
      {manage ? <EmploymentConfiguration /> : null}
    </PageShell>
  );
}

function OpenAppointment({
  assignment,
  manage,
  chosen,
  after,
}: {
  assignment: EmploymentAssignment;
  manage: boolean;
  chosen: boolean;
  after: () => Promise<unknown>;
}) {
  const me = useMe();
  const isHr = me.role === 'HR' || me.role === 'ADMIN';
  return (
    <>
      <AppointmentDetail
        assignment={assignment}
        manage={manage && assignment.personId !== me.id}
        focus={chosen}
        after={after}
      />
      {/* The API gives time accounts to their owner and HR only. */}
      {isHr || assignment.personId === me.id ? (
        <TimeAccounts assignmentId={assignment.id} personId={assignment.personId} manage={isHr} />
      ) : null}
      {isHr && assignment.personId !== me.id ? <Absences assignment={assignment} /> : null}
      {isHr ? (
        <LeaveAccount
          assignmentId={assignment.id}
          personId={assignment.personId}
          manage={assignment.personId !== me.id}
        />
      ) : null}
    </>
  );
}

function CreateAppointment({ after }: { after: () => Promise<unknown> }) {
  const t = useTranslations('pages.employment');
  return (
    <SectionCard>
      <details>
        <summary>{t('create')}</summary>
        <p>{t('createHint')}</p>
        <NativeForm
          path="/v1/employment/assignments"
          fields={assignmentFields}
          inputSchema={AppointmentInput}
          responseSchema={EmploymentAssignmentRecordSchema}
          submitLabel="employmentCreate"
          after={after}
        />
      </details>
    </SectionCard>
  );
}
