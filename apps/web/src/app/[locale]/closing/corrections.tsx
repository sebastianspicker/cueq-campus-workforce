'use client';

/** After an approved request: one person's records of the month, to change, cancel or add. */
import { useState } from 'react';
import {
  ClosingPeopleSchema,
  ClosingPersonRecordsSchema,
  type ClosingPeriod,
  type ClosingPersonRecords,
} from '@cueq/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { LoadingSpinner } from '../../../components/LoadingSpinner';
import { StatusBadge } from '../../../components/StatusBadge';
import { StatusBanner } from '../../../components/StatusBanner';
import { FormField } from '../../../components/FormField';
import { ChosenPerson, Matches } from '../../../shared/native-hr/person-picker';
import { PickerStatus } from '../../../shared/native-hr/picker-status';
import { useNativeResource } from '../../../shared/native-hr/use-native-resource';
import { formatDayRange } from '../../../shared/time/format';
import {
  bookingSpan,
  matching,
  type AbsenceRecord,
  type BookingRecord,
  type CorrectionTarget,
} from './correction-draft';
import {
  AbsenceForm,
  BookingForm,
  CancelBooking,
  RemoveDays,
  useCorrection,
} from './correction-forms';

export function Corrections({
  period,
  workflowId,
  onDone,
}: {
  period: ClosingPeriod;
  workflowId: string;
  onDone: (text: string) => Promise<unknown>;
}) {
  const t = useTranslations('pages.closing');
  const [person, setPerson] = useState({ id: '', name: '' });
  return (
    <section aria-labelledby="corrections-title">
      <h3 id="corrections-title">{t('correct.title')}</h3>
      <p>{t('correct.text')}</p>
      <PeriodPerson
        periodId={period.id}
        person={person}
        onChange={(id, name) => setPerson({ id, name })}
      />
      {person.id ? (
        <PersonRecords
          key={person.id}
          target={{
            periodId: period.id,
            workflowId,
            personId: person.id,
            personName: person.name,
          }}
          month={period.periodStart.slice(0, 7)}
          onDone={onDone}
        />
      ) : null}
    </section>
  );
}

const MATCHES_SHOWN = 20;

/** Chosen from those the closing covers; reading them needs no right to the staff directory. */
function PeriodPerson({
  periodId,
  person,
  onChange,
}: {
  periodId: string;
  person: { id: string; name: string };
  onChange: (id: string, name: string) => void;
}) {
  const t = useTranslations('pages.closing');
  const picker = useTranslations('pages.nativeHr');
  const people = useNativeResource(`/v1/closing-periods/${periodId}/people`, ClosingPeopleSchema);
  const [query, setQuery] = useState('');
  if (person.id)
    return (
      <ChosenPerson
        label={t('correct.person')}
        name={person.name}
        error={null}
        onChange={() => onChange('', '')}
      />
    );
  const hits = matching(people.data?.items ?? [], query);
  return (
    <div>
      <FormField label={t('correct.person')} hint={picker('typeName')}>
        <input
          type="search"
          autoComplete="off"
          maxLength={100}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </FormField>
      <Matches
        people={hits.slice(0, MATCHES_SHOWN)}
        onChoose={({ id, firstName, lastName }) => {
          setQuery('');
          onChange(id, `${lastName}, ${firstName}`);
        }}
      />
      {hits.length > MATCHES_SHOWN ? <p role="status">{t('correct.moreMatches')}</p> : null}
      <PickerStatus
        phase={people.phase}
        empty={query.trim() !== '' && !hits.length}
        onReload={people.load}
      />
    </div>
  );
}

type Open =
  | { form: 'addBooking' | 'addAbsence' }
  | { form: 'changeBooking' | 'cancelBooking'; booking: BookingRecord }
  | { form: 'removeDays'; absence: AbsenceRecord };

function PersonRecords({
  target,
  month,
  onDone,
}: {
  target: Omit<CorrectionTarget, 'assignments'>;
  month: string;
  onDone: (text: string) => Promise<unknown>;
}) {
  const t = useTranslations('pages.closing');
  const records = useNativeResource(
    `/v1/closing-periods/${target.periodId}/people/${target.personId}/records`,
    ClosingPersonRecordsSchema,
  );
  const [open, setOpen] = useState<Open | null>(null);
  return (
    <>
      {records.phase === 'loading' ? <LoadingSpinner label={t('loading')} /> : null}
      <StatusBanner error={records.error} />
      {records.data ? (
        <>
          <Records records={records.data} onOpen={setOpen} />
          <OpenForm
            open={open}
            target={{ ...target, assignments: records.data.assignments }}
            month={month}
            onClose={() => setOpen(null)}
            onSaved={(text) => {
              setOpen(null);
              return Promise.all([records.load(), onDone(text)]);
            }}
          />
        </>
      ) : null}
    </>
  );
}

function OpenForm({
  open,
  ...form
}: {
  open: Open | null;
  target: CorrectionTarget;
  month: string;
  onClose: () => void;
  onSaved: (text: string) => Promise<unknown>;
}) {
  // Lives here and not in the dialog: the dialog closes before the request is sent.
  const cancellation = useCorrection(form);
  const { target } = form;
  return (
    <>
      <StatusBanner error={cancellation.error} />
      {open?.form === 'addBooking' ? <BookingForm {...form} /> : null}
      {open?.form === 'changeBooking' ? (
        <BookingForm key={open.booking.id} {...form} booking={open.booking} />
      ) : null}
      {open?.form === 'cancelBooking' ? (
        <CancelBooking
          booking={open.booking}
          personName={target.personName}
          onClose={form.onClose}
          onConfirm={(reason) =>
            cancellation.booking(
              {
                workflowId: target.workflowId,
                personId: target.personId,
                bookingId: open.booking.id,
                cancel: true,
                reason,
              },
              'cancelled',
            )
          }
        />
      ) : null}
      {open?.form === 'addAbsence' ? <AbsenceForm {...form} /> : null}
      {open?.form === 'removeDays' ? (
        <RemoveDays key={open.absence.id} {...form} absence={open.absence} />
      ) : null}
    </>
  );
}

function Records({
  records,
  onOpen,
}: {
  records: ClosingPersonRecords;
  onOpen: (open: Open) => void;
}) {
  const t = useTranslations('pages.closing');
  return (
    <>
      <BookingTable bookings={records.bookings} onOpen={onOpen} />
      <AbsenceTable absences={records.absences} onOpen={onOpen} />
      <div className="cq-inline-actions">
        {(['addBooking', 'addAbsence'] as const).map((name) => (
          <button
            key={name}
            type="button"
            className="cq-btn-secondary"
            onClick={() => onOpen({ form: name })}
          >
            {t(`correct.${name}`)}
          </button>
        ))}
      </div>
    </>
  );
}

function BookingTable({
  bookings,
  onOpen,
}: {
  bookings: BookingRecord[];
  onOpen: (open: Open) => void;
}) {
  const t = useTranslations('pages.closing');
  const locale = useLocale();
  if (!bookings.length) return <p>{t('correct.noBookings')}</p>;
  return (
    <div className="cq-table-scroll">
      <table className="cq-data-table">
        <caption>{t('correct.bookings')}</caption>
        <thead>
          <tr>
            <th scope="col">{t('correct.time')}</th>
            <th scope="col">{t('correct.kind')}</th>
            <th scope="col">{t('correct.change')}</th>
          </tr>
        </thead>
        <tbody>
          {bookings.map((booking) => {
            const span = bookingSpan(booking, locale, t('correct.openEnd'));
            return (
              <tr key={booking.id}>
                <th scope="row">{span}</th>
                <td>
                  {(locale === 'en' && booking.timeTypeNameEn) || booking.timeTypeName}
                  <br />
                  <small>{booking.assignmentLabel}</small>
                </td>
                <td className="cq-state-cell">
                  {(['changeBooking', 'cancelBooking'] as const).map((form) => (
                    <button
                      key={form}
                      type="button"
                      className="cq-btn-link"
                      aria-label={t(`correct.${form}Of`, { span })}
                      onClick={() => onOpen({ form, booking })}
                    >
                      {t(`correct.${form}`)}
                    </button>
                  ))}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function AbsenceTable({
  absences,
  onOpen,
}: {
  absences: AbsenceRecord[];
  onOpen: (open: Open) => void;
}) {
  const t = useTranslations('pages.closing');
  const tKind = useTranslations('app.status');
  const locale = useLocale();
  if (!absences.length) return <p>{t('correct.noAbsences')}</p>;
  return (
    <div className="cq-table-scroll">
      <table className="cq-data-table">
        <caption>{t('correct.absences')}</caption>
        <thead>
          <tr>
            <th scope="col">{t('correct.days')}</th>
            <th scope="col">{t('correct.kind')}</th>
            <th scope="col">{t('correct.state')}</th>
          </tr>
        </thead>
        <tbody>
          {absences.map((absence) => {
            const range = formatDayRange(absence.startDate, absence.endDate, locale);
            return (
              <tr key={absence.id}>
                <th scope="row">{range}</th>
                <td>
                  {tKind(absence.type)}
                  <br />
                  <small>{absence.assignmentLabel}</small>
                </td>
                <td className="cq-state-cell">
                  <StatusBadge status={absence.status} />
                  {absence.status === 'APPROVED' ? (
                    <button
                      type="button"
                      className="cq-btn-link"
                      aria-label={t('correct.removeDaysOf', { range })}
                      onClick={() => onOpen({ form: 'removeDays', absence })}
                    >
                      {t('correct.removeDays')}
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
