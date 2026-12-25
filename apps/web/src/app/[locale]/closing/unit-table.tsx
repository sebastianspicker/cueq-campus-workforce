/** One row per unit of a month: how far it is, and where somebody has to act. */
import type { ClosingPeriod } from '@cueq/contracts';
import { useTranslations } from 'next-intl';
import {
  currentStation,
  isYourTurn,
  stationsOf,
  stationState,
  type Station,
  type Viewer,
} from './closing-state';

type Translate = ReturnType<typeof useTranslations<'pages.closing'>>;

export function unitName(
  t: Translate,
  period: Pick<ClosingPeriod, 'organizationUnitName'>,
): string {
  return period.organizationUnitName ?? t('wholeUniversity');
}

const COLUMNS: Station[] = ['book', 'lead', 'hr', 'export'];

function Cell({
  period,
  station,
  viewer,
}: {
  period: ClosingPeriod;
  station: Station;
  viewer: Viewer;
}) {
  const t = useTranslations('pages.closing');
  if (!stationsOf(period).includes(station))
    return <td data-label={t(`station.${station}`)}>{t('notNeeded')}</td>;
  const state = stationState(period, station);
  const turn = state === 'current' && isYourTurn(period, viewer);
  return (
    <td data-state={turn ? 'turn' : state} data-label={t(`station.${station}`)}>
      {t(turn ? 'yourTurn' : `cell.${station}.${state}`)}
    </td>
  );
}

export function UnitTable({
  periods,
  viewer,
  selectedId,
  onSelect,
}: {
  periods: ClosingPeriod[];
  viewer: Viewer;
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const t = useTranslations('pages.closing');
  const exported = periods.filter((period) => currentStation(period) === null).length;
  const turns = periods.filter((period) => isYourTurn(period, viewer)).length;
  return (
    <section aria-labelledby="units-title">
      <h2 id="units-title">{t('units')}</h2>
      <p>
        {t('progress', { exported, total: periods.length })}{' '}
        {turns ? t('turns', { count: turns }) : null}
      </p>
      <table className="cq-matrix">
        <thead>
          <tr>
            <th scope="col">{t('unit')}</th>
            {COLUMNS.map((station) => (
              <th key={station} scope="col">
                {t(`station.${station}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {periods.map((period) => (
            <tr key={period.id} data-selected={period.id === selectedId || undefined}>
              <th scope="row">
                <button
                  type="button"
                  className="cq-btn-link"
                  aria-current={period.id === selectedId || undefined}
                  onClick={() => onSelect(period.id)}
                >
                  {unitName(t, period)}
                </button>
              </th>
              {COLUMNS.map((station) => (
                <Cell key={station} period={period} station={station} viewer={viewer} />
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
