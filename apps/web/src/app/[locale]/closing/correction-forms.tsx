'use client';

/** The four corrections of a closed month. Each needs a reason, which the audit log keeps. */
import { useState, type FormEvent, type ReactNode } from 'react';
import {
  AbsenceTypeSchema,
  ClosingBookingCorrectionResponseSchema,
  type ClosingAbsenceCorrection,
} from '@cueq/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { FormField } from '../../../components/FormField';
import { StatusBanner } from '../../../components/StatusBanner';
import { DetailHeading } from '../../../shared/native-hr/detail-heading';
import { TimeTypePicker } from '../../../shared/native-hr/time-type-picker';
import { useNativeMutation } from '../../../shared/native-hr/use-native-resource';
import { monthBounds } from '../../../shared/time/calendar-defaults';
import { DayFields } from '../../../shared/time/day-fields';
import { isoInstantToLocalDateTimeInput } from '../../../shared/time/datetime-local';
import {
  bookingCorrection,
  bookingSpan,
  type AbsenceRecord,
  type BookingRecord,
  type CorrectionTarget,
} from './correction-draft';

interface FormProps {
  target: CorrectionTarget;
  /** YYYY-MM */
  month: string;
  onClose: () => void;
  onSaved: (text: string) => Promise<unknown>;
}

export function useCorrection({ target, onSaved }: Pick<FormProps, 'target' | 'onSaved'>) {
  const t = useTranslations('pages.closing');
  const mutation = useNativeMutation();
  const path = `/v1/closing-periods/${target.periodId}/corrections`;
  return {
    loading: mutation.loading,
    error: mutation.error,
    async booking(body: unknown, text: 'changed' | 'added' | 'cancelled') {
      const saved = await mutation.save(
        `${path}/bookings`,
        body,
        ClosingBookingCorrectionResponseSchema,
      );
      if (saved) await onSaved(t(`correct.${text}`, { name: target.personName }));
    },
    absence(change: ClosingAbsenceCorrection['change'], reason: string) {
      return mutation.save(
        `${path}/absences`,
        { workflowId: target.workflowId, personId: target.personId, reason, change },
        // The records are loaded again, so nothing is read from the answer.
        { parse: (answer: unknown) => answer },
        () => onSaved(t('correct.absenceSaved', { name: target.personName })),
      );
    },
  };
}

/** The frame of the forms: heading, fields, reason, and the way out. */
function CorrectionFrame({
  title,
  error,
  loading,
  onClose,
  onSubmit,
  children,
}: {
  title: string;
  error: string | null;
  loading: boolean;
  onClose: () => void;
  onSubmit: (reason: string) => void;
  children: ReactNode;
}) {
  const t = useTranslations('pages.closing');
  const [reason, setReason] = useState('');
  return (
    <div className="cq-space-top-lg">
      <DetailHeading>{title}</DetailHeading>
      <form
        className="cq-native-form"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          onSubmit(reason.trim());
        }}
      >
        <fieldset disabled={loading}>
          {children}
          <FormField label={t('reason')} hint={t('reasonHint')} required>
            <textarea
              required
              rows={3}
              minLength={10}
              maxLength={1000}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </FormField>
          <div className="cq-inline-actions">
            <button type="submit">{t('correct.save')}</button>
            <button type="button" className="cq-btn-secondary" onClick={onClose}>
              {t('correct.close')}
            </button>
          </div>
        </fieldset>
      </form>
      <StatusBanner error={error} />
    </div>
  );
}

export function BookingForm({ booking, ...props }: FormProps & { booking?: BookingRecord }) {
  const { target, onClose } = props;
  const t = useTranslations('pages.closing');
  const locale = useLocale();
  const send = useCorrection(props);
  const [invalid, setInvalid] = useState(false);
  const [draft, setDraft] = useState({
    start: booking ? isoInstantToLocalDateTimeInput(booking.startTime) : '',
    end: booking?.endTime ? isoInstantToLocalDateTimeInput(booking.endTime) : '',
    timeTypeId: booking?.timeTypeId ?? '',
    assignmentId: onlyOne(target.assignments),
  });
  const title = booking
    ? t('correct.changeBookingOf', { span: bookingSpan(booking, locale, t('correct.openEnd')) })
    : t('correct.addBookingFor', { name: target.personName });
  return (
    <CorrectionFrame
      title={title}
      error={invalid ? t('correct.invalidTime') : send.error}
      loading={send.loading}
      onClose={onClose}
      onSubmit={(reason) => {
        const body = bookingCorrection(target, { ...draft, reason }, booking?.id, booking);
        setInvalid(!body);
        if (body) void send.booking(body, booking ? 'changed' : 'added');
      }}
    >
      <div className="cq-grid-2">
        {(['start', 'end'] as const).map((field) => (
          <FormField key={field} label={t(`correct.${field}`)} required>
            <input
              type="datetime-local"
              required
              value={draft[field]}
              onChange={(event) => setDraft({ ...draft, [field]: event.target.value })}
            />
          </FormField>
        ))}
        <TimeTypePicker
          label={t('correct.kind')}
          required
          value={draft.timeTypeId}
          onChange={(timeTypeId) => setDraft({ ...draft, timeTypeId })}
        />
        {booking ? null : (
          <Appointment
            assignments={target.assignments}
            value={draft.assignmentId}
            onChange={(assignmentId) => setDraft({ ...draft, assignmentId })}
          />
        )}
      </div>
    </CorrectionFrame>
  );
}

const onlyOne = (assignments: CorrectionTarget['assignments']) =>
  assignments.length === 1 ? (assignments[0]?.id ?? '') : '';

function Appointment({
  assignments,
  value,
  onChange,
}: {
  assignments: CorrectionTarget['assignments'];
  value: string;
  onChange: (value: string) => void;
}) {
  const t = useTranslations('pages.nativeHr');
  return (
    <FormField label={t('fields.assignmentId')} required>
      <select required value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">{t('choose')}</option>
        {assignments.map(({ id, label }) => (
          <option key={id} value={id}>
            {label}
          </option>
        ))}
      </select>
    </FormField>
  );
}

/** Asks before a booking is removed; sending is left to the caller, who outlives the dialog. */
export function CancelBooking({
  booking,
  personName,
  onClose,
  onConfirm,
}: {
  booking: BookingRecord;
  personName: string;
  onClose: () => void;
  onConfirm: (reason: string) => unknown;
}) {
  const t = useTranslations('pages.closing');
  const locale = useLocale();
  return (
    <ConfirmDialog
      title={t('correct.cancelTitle')}
      confirmLabel={t('correct.cancelBooking')}
      danger
      reason={{ label: t('reason'), hint: t('reasonHint'), minLength: 10 }}
      onClose={onClose}
      onConfirm={onConfirm}
    >
      <p>
        {personName}, {bookingSpan(booking, locale, t('correct.openEnd'))}
      </p>
      <p>{t('correct.cancelText')}</p>
    </ConfirmDialog>
  );
}

export function AbsenceForm(props: FormProps) {
  const { target, month, onClose } = props;
  const t = useTranslations('pages.closing');
  const tKind = useTranslations('app.status');
  const send = useCorrection(props);
  const bounds = monthBounds(month);
  const [draft, setDraft] = useState({
    type: '',
    first: '',
    last: '',
    assignmentId: onlyOne(target.assignments),
  });
  return (
    <CorrectionFrame
      title={t('correct.addAbsenceFor', { name: target.personName })}
      error={send.error}
      loading={send.loading}
      onClose={onClose}
      onSubmit={(reason) =>
        void send.absence(
          {
            action: 'RECORD',
            type: AbsenceTypeSchema.parse(draft.type),
            startDate: draft.first,
            endDate: draft.last,
            assignmentId: draft.assignmentId,
          },
          reason,
        )
      }
    >
      <div className="cq-grid-2">
        <FormField label={t('correct.kind')} required>
          <select
            required
            value={draft.type}
            onChange={(event) => setDraft({ ...draft, type: event.target.value })}
          >
            <option value="">{t('correct.choose')}</option>
            {AbsenceTypeSchema.options.map((type) => (
              <option key={type} value={type}>
                {tKind(type)}
              </option>
            ))}
          </select>
        </FormField>
        <Appointment
          assignments={target.assignments}
          value={draft.assignmentId}
          onChange={(assignmentId) => setDraft({ ...draft, assignmentId })}
        />
        <DayFields
          first={draft.first}
          last={draft.last}
          min={bounds.first}
          max={bounds.last}
          onChange={(days) => setDraft({ ...draft, ...days })}
        />
      </div>
    </CorrectionFrame>
  );
}

export function RemoveDays({ absence, ...props }: FormProps & { absence: AbsenceRecord }) {
  const t = useTranslations('pages.closing');
  const tKind = useTranslations('app.status');
  const send = useCorrection(props);
  // Only the days inside this month are open for a correction.
  const bounds = monthBounds(props.month);
  const min = absence.startDate > bounds.first ? absence.startDate : bounds.first;
  const max = absence.endDate < bounds.last ? absence.endDate : bounds.last;
  const [days, setDays] = useState({ first: min, last: max });
  return (
    <CorrectionFrame
      title={t('correct.removeDaysFrom', {
        kind: tKind(absence.type),
        name: props.target.personName,
      })}
      error={send.error}
      loading={send.loading}
      onClose={props.onClose}
      onSubmit={(reason) =>
        void send.absence(
          { action: 'REMOVE_DAYS', absenceId: absence.id, from: days.first, to: days.last },
          reason,
        )
      }
    >
      <div className="cq-grid-2">
        <DayFields
          {...days}
          min={min}
          max={max}
          onChange={(change) => setDays({ ...days, ...change })}
        />
      </div>
    </CorrectionFrame>
  );
}
