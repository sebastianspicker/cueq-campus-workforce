'use client';

/** The caller's bookings, corrections to them and overtime requests. */
import { useTranslations } from 'next-intl';
import { LoadingSpinner } from '../../../components/LoadingSpinner';
import { PageShell } from '../../../components/PageShell';
import { StatusBanner } from '../../../components/StatusBanner';
import { BookingTable } from './booking-table';
import { CorrectionForm } from './correction-form';
import { MissingBookingForm } from './missing-booking-form';
import { OvertimeForm } from './overtime-form';
import { useBookings } from './use-bookings';

export default function BookingsPage() {
  const t = useTranslations('pages.bookings');
  const bookings = useBookings(t);

  return (
    <PageShell title={t('title')} description={t('description')}>
      <StatusBanner message={bookings.message} error={bookings.error} />
      {bookings.selected ? (
        <CorrectionForm
          key={bookings.selected.id}
          t={t}
          booking={bookings.selected}
          saving={bookings.saving}
          onSubmit={bookings.requestCorrection}
          onCancel={() => bookings.select(null)}
        />
      ) : null}
      {bookings.items ? (
        <BookingTable
          t={t}
          items={bookings.items}
          selectedId={bookings.selected?.id ?? null}
          onSelect={bookings.select}
          onMore={bookings.hasMore ? bookings.loadMore : null}
          loading={bookings.loading}
        />
      ) : bookings.error ? null : (
        <LoadingSpinner label={t('loading')} />
      )}
      <MissingBookingForm t={t} saving={bookings.saving} onSubmit={bookings.requestMissing} />
      <OvertimeForm
        t={t}
        saving={bookings.saving}
        maySupplement={bookings.mayAddSupplement}
        onSubmit={bookings.requestOvertime}
      />
    </PageShell>
  );
}
