import type { Booking } from '@cueq/contracts';
import { useLocale, type useTranslations } from 'next-intl';
import {
  formatDay,
  formatDayShort,
  formatHours,
  formatTime,
  formatWeekday,
} from '../../../shared/time/format';

type TranslationFn = ReturnType<typeof useTranslations>;

/** Newest booking first, as the API returns them. */
export function BookingTable({
  t,
  items,
  selectedId,
  onSelect,
  onMore,
  loading,
}: {
  t: TranslationFn;
  items: Booking[];
  selectedId: string | null;
  onSelect: (booking: Booking) => void;
  onMore: (() => void) | null;
  loading: boolean;
}) {
  const locale = useLocale();
  if (items.length === 0) return <p>{t('noBookings')}</p>;
  const endLabel = (startTime: string, endTime: string) => {
    const sameDay = formatDay(startTime, locale) === formatDay(endTime, locale);
    const time = formatTime(endTime, locale);
    return sameDay ? time : t('nextDay', { day: formatWeekday(endTime, locale), time });
  };
  return (
    <section aria-labelledby="bookings-title">
      <h2 id="bookings-title">{t('listTitle')}</h2>
      <div className="cq-table-scroll">
        <table className="cq-data-table">
          <thead>
            <tr>
              <th scope="col">{t('day')}</th>
              <th scope="col">{t('time')}</th>
              <th scope="col" className="cq-num">
                {t('duration')}
              </th>
              <th scope="col">
                <span className="cq-sr-only">{t('action')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {items.map((booking) => {
              const day = formatDay(booking.startTime, locale);
              return (
                <tr key={booking.id} data-selected={booking.id === selectedId || undefined}>
                  <th scope="row">
                    {formatWeekday(booking.startTime, locale, true)},{' '}
                    {formatDayShort(booking.startTime, locale)}
                  </th>
                  <td>
                    {booking.endTime
                      ? t('fromTo', {
                          from: formatTime(booking.startTime, locale),
                          to: endLabel(booking.startTime, booking.endTime),
                        })
                      : t('since', { from: formatTime(booking.startTime, locale) })}
                    <small>{t(`category.${booking.timeTypeCategory}`)}</small>
                  </td>
                  <td className="cq-num">
                    {booking.endTime
                      ? formatHours(
                          (Date.parse(booking.endTime) - Date.parse(booking.startTime)) / 3_600_000,
                        )
                      : null}
                  </td>
                  <td className="cq-num">
                    <button
                      type="button"
                      className="cq-btn-ghost cq-btn-sm"
                      aria-label={t('correctOne', {
                        day,
                        time: formatTime(booking.startTime, locale),
                      })}
                      onClick={() => onSelect(booking)}
                    >
                      {t('correct')}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {onMore ? (
        <button type="button" className="cq-btn-secondary" disabled={loading} onClick={onMore}>
          {t('older')}
        </button>
      ) : null}
    </section>
  );
}
