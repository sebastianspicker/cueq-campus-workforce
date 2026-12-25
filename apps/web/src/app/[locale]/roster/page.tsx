'use client';

/** Rosters: one's own shifts for everybody, the plan of a unit for those who lead or plan it. */
import { useState } from 'react';
import type { UserProfile } from '@cueq/contracts';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useOptionalSessionContext } from '../../../components/AppWorkspace';
import { PageShell } from '../../../components/PageShell';
import { MyShifts } from './my-shifts';
import { seesPlans } from './roster-model';
import { UnitPlan } from './unit-plan';

export default function RosterPage() {
  const profile = useOptionalSessionContext()?.profile;
  const linkedId = useSearchParams().get('roster');
  // What is offered depends on the role, so nothing is loaded before it is known.
  return profile ? <Roster key={profile.id} profile={profile} linkedId={linkedId} /> : null;
}

function Roster({ profile, linkedId }: { profile: UserProfile; linkedId: string | null }) {
  const t = useTranslations('pages.roster');
  const planning = seesPlans(profile.role);
  const [view, setView] = useState<'mine' | 'plan'>(planning && linkedId ? 'plan' : 'mine');
  return (
    <PageShell title={t('title')}>
      {planning ? (
        <div className="cq-tabs" role="group" aria-label={t('views')}>
          {(['mine', 'plan'] as const).map((name) => (
            <button
              key={name}
              type="button"
              aria-pressed={name === view}
              onClick={() => setView(name)}
            >
              {t(`view.${name}`)}
            </button>
          ))}
        </div>
      ) : null}
      {view === 'mine' ? (
        <MyShifts personId={profile.id} />
      ) : (
        <UnitPlan profile={profile} initialId={linkedId} />
      )}
    </PageShell>
  );
}
