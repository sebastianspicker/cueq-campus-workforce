'use client';

/** HR's view of another person's absences: what is entered, a new entry, and days taken back. */
import { useState } from 'react';
import { AbsencePageSchema, type Absence, type EmploymentAssignment } from '@cueq/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { FormField } from '../../../components/FormField';
import { NativePanel } from '../../../shared/native-hr/native-panels';
import { useNativeCollection } from '../../../shared/native-hr/use-native-resource';
import { berlinMonth } from '../../../shared/time/calendar-defaults';
import { formatDayShort, formatNumber } from '../../../shared/time/format';
import { EnterAbsence, RemoveAbsenceDays } from './absence-forms';

const YEARS_BACK = 5;

export function Absences({ assignment }: { assignment: EmploymentAssignment }) {
  const t = useTranslations('pages.employment');
  const thisYear = Number(berlinMonth(new Date()).slice(0, 4));
  const [year, setYear] = useState(thisYear);
  const [removing, setRemoving] = useState<Absence | null>(null);
  const query = new URLSearchParams({
    personId: assignment.personId,
    assignmentId: assignment.id,
    from: `${year}-01-01`,
    to: `${year}-12-31`,
  });
  const resource = useNativeCollection(`/v1/absences?${query}`, AbsencePageSchema);
  const items = resource.data?.items ?? [];
  return (
    <NativePanel
      title="employmentAbsences"
      phase={resource.phase}
      refreshing={resource.refreshing}
      error={resource.error}
      reload={resource.load}
      more={resource.data?.nextCursor ? resource.more : undefined}
    >
      <FormField label={t('absences.year')}>
        <select
          value={year}
          onChange={(event) => {
            setRemoving(null);
            setYear(Number(event.target.value));
          }}
        >
          {Array.from({ length: YEARS_BACK + 2 }, (_, i) => thisYear + 1 - i).map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </select>
      </FormField>
      {items.length ? (
        <AbsenceTable items={items} onRemove={setRemoving} />
      ) : (
        <p>{t('absences.none', { year: String(year) })}</p>
      )}
      {removing ? (
        <RemoveAbsenceDays
          key={removing.id}
          absence={removing}
          onClose={() => setRemoving(null)}
          after={resource.load}
        />
      ) : null}
      <p>{t('absences.closedMonths')}</p>
      <EnterAbsence
        personId={assignment.personId}
        assignmentId={assignment.id}
        after={resource.load}
      />
    </NativePanel>
  );
}

function AbsenceTable({
  items,
  onRemove,
}: {
  items: Absence[];
  onRemove: (absence: Absence) => void;
}) {
  const t = useTranslations('pages.employment');
  const tStatus = useTranslations('app.status');
  const locale = useLocale();
  return (
    <div className="cq-table-scroll">
      <table className="cq-data-table">
        <thead>
          <tr>
            <th scope="col">{t('absences.kind')}</th>
            <th scope="col">{t('period')}</th>
            <th scope="col">{t('absences.days')}</th>
            <th scope="col">{t('absences.state')}</th>
            <th scope="col">
              <span className="cq-sr-only">{t('absences.remove')}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => {
            const span = t('fromTo', {
              from: formatDayShort(item.startDate, locale),
              to: formatDayShort(item.endDate, locale),
            });
            return (
              <tr key={item.id}>
                <th scope="row">{tStatus(item.type)}</th>
                <td>{span}</td>
                <td>{formatNumber(item.days, locale)}</td>
                <td>{tStatus(item.status)}</td>
                <td>
                  {item.status === 'APPROVED' ? (
                    <button
                      type="button"
                      className="cq-btn-link"
                      aria-label={t('absences.removeOf', { kind: tStatus(item.type), span })}
                      onClick={() => onRemove(item)}
                    >
                      {t('absences.remove')}
                    </button>
                  ) : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
