'use client';

import {
  PlanVsActualResponseSchema,
  type PlanVsActualSlot,
  type RosterDetail,
} from '@cueq/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { PickerStatus } from '../../../shared/native-hr/picker-status';
import { useNativeResource } from '../../../shared/native-hr/use-native-resource';
import { deviations, fullName, shiftLabel } from './roster-model';

/** Only rendered for those who may read a roster, which is who may read this comparison. */
export function PlanActual({ roster }: { roster: RosterDetail }) {
  const t = useTranslations('pages.roster');
  const report = useNativeResource(
    `/v1/rosters/${encodeURIComponent(roster.id)}/plan-vs-actual`,
    PlanVsActualResponseSchema,
  );
  return (
    <section aria-labelledby="plan-actual">
      <h3 id="plan-actual">{t('actual.title')}</h3>
      <PickerStatus phase={report.phase} empty={false} onReload={report.load} />
      {report.data ? <Deviations roster={roster} slots={report.data.slots} /> : null}
    </section>
  );
}

function Deviations({ roster, slots }: { roster: RosterDetail; slots: PlanVsActualSlot[] }) {
  const t = useTranslations('pages.roster');
  const locale = useLocale();
  const { ended, gaps, over } = deviations(slots, Date.now());
  if (!ended) return <p>{t('actual.nothingYet')}</p>;
  if (!gaps.length && !over.length) return <p>{t('actual.none')}</p>;
  const names = (shiftId: string) =>
    roster.shifts
      .find((shift) => shift.id === shiftId)
      ?.assignments.map(fullName)
      .join('; ') || t('actual.nobody');
  return (
    <>
      {(
        [
          ['gaps', gaps],
          ['over', over],
        ] as const
      ).map(([kind, items]) =>
        items.length ? (
          <div key={kind}>
            <h4>{t(`actual.${kind}`)}</h4>
            <ul className="cq-checks">
              {items.map((slot) => (
                <li key={slot.shiftId}>
                  <p>{shiftLabel(t, slot, locale)}</p>
                  <p>
                    {t('actual.present', {
                      present: slot.actualHeadcount,
                      planned: slot.plannedHeadcount,
                    })}
                  </p>
                  <p>{t('actual.assigned', { names: names(slot.shiftId) })}</p>
                </li>
              ))}
            </ul>
          </div>
        ) : null,
      )}
    </>
  );
}
