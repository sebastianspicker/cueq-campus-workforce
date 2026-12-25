'use client';

import { useState } from 'react';
import { RosterDetailSchema, type RosterDetail, type UserProfile } from '@cueq/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { StatusBadge } from '../../../components/StatusBadge';
import { StatusBanner } from '../../../components/StatusBanner';
import { useFocusOnOpen } from '../../../components/use-focus-on-open';
import { PickerStatus } from '../../../shared/native-hr/picker-status';
import { useNativeResource } from '../../../shared/native-hr/use-native-resource';
import { PlanActual } from './plan-actual';
import { RosterActions } from './roster-actions';
import { RosterGrid } from './roster-grid';
import { canWrite, periodText, problemCount, problemsByShift, type Conflict } from './roster-model';
import { ShiftForm } from './shift-form';
import { ShiftList } from './shift-list';

interface Callbacks {
  onChanged: (message: string) => void;
  onDeleted: (message: string) => void;
}

export function RosterDetailView({
  id,
  profile,
  onChanged,
  onDeleted,
}: { id: string; profile: UserProfile } & Callbacks) {
  const t = useTranslations('pages.roster');
  const roster = useNativeResource(`/v1/rosters/${encodeURIComponent(id)}`, RosterDetailSchema);
  if (!roster.data)
    return <PickerStatus phase={roster.phase} empty={false} onReload={roster.load} />;
  return (
    <section aria-label={t('detail.label')}>
      <StatusBanner error={roster.error} />
      <RosterBody
        roster={roster.data}
        writable={canWrite(
          profile.role,
          profile.organizationUnitId,
          roster.data.organizationUnitId,
        )}
        onChanged={(message) => {
          onChanged(message);
          return roster.load();
        }}
        onDeleted={onDeleted}
      />
    </section>
  );
}

export function RosterBody({
  roster,
  writable,
  onChanged,
  onDeleted,
}: {
  roster: RosterDetail;
  writable: boolean;
  onChanged: (message: string) => unknown;
  onDeleted: (message: string) => void;
}) {
  const t = useTranslations('pages.roster');
  const locale = useLocale();
  const heading = useFocusOnOpen<HTMLHeadingElement>();
  const [conflicts, setConflicts] = useState<Conflict[]>([]);
  const [added, setAdded] = useState(0);
  const editable = writable && roster.status !== 'CLOSED';
  const published = roster.status === 'PUBLISHED';
  const problems = problemsByShift(roster.shifts, conflicts);
  return (
    <>
      <h2 ref={heading} tabIndex={-1}>
        {t('detail.title', {
          unit: roster.organizationUnitName,
          period: periodText(roster, locale),
        })}
      </h2>
      <p>
        <StatusBadge status={roster.status} label={t(`status.${roster.status}`)} />
      </p>
      {editable && published ? <p className="cq-notice">{t('detail.publishedNote')}</p> : null}
      {writable ? (
        <RosterActions
          roster={roster}
          onConflicts={setConflicts}
          onPublished={onChanged}
          onDeleted={onDeleted}
        />
      ) : null}
      {problems.size ? (
        <p className="cq-notice">{t('detail.conflicts', { count: problemCount(problems) })}</p>
      ) : null}
      <RosterGrid roster={roster} />
      <ShiftList roster={roster} editable={editable} problems={problems} onDone={onChanged} />
      {editable ? (
        <ShiftForm
          key={added}
          roster={roster}
          onDone={(message) => {
            setAdded((value) => value + 1);
            return onChanged(message);
          }}
        />
      ) : null}
      {roster.status === 'DRAFT' ? null : <PlanActual roster={roster} />}
    </>
  );
}
