'use client';

import { useState } from 'react';
import { OwnShiftsResponseSchema, type OwnShift } from '@cueq/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { StatusBanner } from '../../../components/StatusBanner';
import { PickerStatus } from '../../../shared/native-hr/picker-status';
import { useNativeResource } from '../../../shared/native-hr/use-native-resource';
import { byDay, dayTitle, shiftLabel, shiftName, timeSpan } from './roster-model';
import { SwapConsents } from './swap-consents';
import { SwapRequest } from './swap-request';

export function MyShifts({ personId }: { personId: string }) {
  const t = useTranslations('pages.roster');
  const [message, setMessage] = useState<string | null>(null);
  const shifts = useNativeResource('/v1/rosters/mine', OwnShiftsResponseSchema);
  return (
    <>
      <StatusBanner message={message} error={shifts.error} />
      <SwapConsents onDone={(text) => (setMessage(text), shifts.load())} />
      <section aria-labelledby="my-shifts">
        <h2 id="my-shifts">{t('mine.title')}</h2>
        <PickerStatus phase={shifts.phase} empty={false} onReload={shifts.load} />
        {shifts.data ? (
          <ShiftDays shifts={shifts.data.items} personId={personId} onDone={setMessage} />
        ) : null}
      </section>
    </>
  );
}

export function ShiftDays({
  shifts,
  personId,
  onDone,
}: {
  shifts: OwnShift[];
  personId: string;
  onDone: (message: string) => void;
}) {
  const t = useTranslations('pages.roster');
  const locale = useLocale();
  const [swapId, setSwapId] = useState<string | null>(null);
  if (!shifts.length) return <p>{t('mine.empty')}</p>;
  return (
    <ul className="cq-checks">
      {byDay(shifts).map(({ day, items }) => (
        <li key={day}>
          <h3>{dayTitle(day, locale)}</h3>
          {items.map((shift) => (
            <div key={shift.shiftId}>
              <p>
                <strong>{timeSpan(shift, locale)}</strong> {shiftName(t, shift.shiftType)}
                <br />
                {shift.organizationUnitName}
              </p>
              {swapId === shift.shiftId ? (
                <SwapRequest
                  shift={shift}
                  personId={personId}
                  onClose={() => setSwapId(null)}
                  onDone={(text) => {
                    setSwapId(null);
                    onDone(text);
                  }}
                />
              ) : Date.parse(shift.startTime) > Date.now() ? (
                <button
                  type="button"
                  className="cq-btn-secondary cq-btn-sm"
                  aria-label={t('mine.swapFor', { shift: shiftLabel(t, shift, locale) })}
                  onClick={() => setSwapId(shift.shiftId)}
                >
                  {t('mine.swap')}
                </button>
              ) : null}
            </div>
          ))}
        </li>
      ))}
    </ul>
  );
}
