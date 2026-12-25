'use client';

import { useTranslations } from 'next-intl';
import { PersonnelProfileSchema } from '@cueq/contracts';
import { DetailHeading } from '../../../shared/native-hr/detail-heading';
import { NativePanel } from '../../../shared/native-hr/native-panels';
import { useMe } from '../../../shared/native-hr/use-me';
import { useNativeResource } from '../../../shared/native-hr/use-native-resource';
import { ProfileChangesPanel } from './profile-changes';
import { ProfileRequest } from './profile-request';
import { ProfileValues } from './profile-values';
import { Relationships } from './relationships';
import { useProfileChanges } from './use-profile-changes';

/** One person: profile, change requests and relationships share their reloads. */
export function PersonnelProfilePanel({ personId }: { personId: string }) {
  const t = useTranslations('pages.personnel');
  const me = useMe();
  const resource = useNativeResource(`/v1/personnel/${personId}`, PersonnelProfileSchema);
  const changes = useProfileChanges();
  const profile = resource.data;
  const own = profile?.id === me.id;
  const reload = () => Promise.all([resource.load(), changes.load()]);
  return (
    <>
      <NativePanel
        title="profile"
        phase={resource.phase}
        refreshing={resource.refreshing}
        error={resource.error}
        reload={resource.load}
      >
        {profile ? (
          <>
            <DetailHeading focus={personId !== 'me'}>
              {own ? t('myRecord') : `${profile.firstName} ${profile.lastName}`}
            </DetailHeading>
            <ProfileValues profile={profile} />
            {own && me.can('profile.request') ? (
              <ProfileRequest profile={profile} after={reload} />
            ) : null}
          </>
        ) : null}
      </NativePanel>
      {me.can('profile.request') || me.can('profile.approve') ? (
        <ProfileChangesPanel changes={changes} after={reload} />
      ) : null}
      {profile ? <Relationships personId={profile.id} /> : null}
    </>
  );
}
