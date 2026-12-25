'use client';

import { useState } from 'react';
import { RosterPageSchema, type RosterSummary, type UserProfile } from '@cueq/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { FormField } from '../../../components/FormField';
import { StatusBanner } from '../../../components/StatusBanner';
import { OrganizationPicker } from '../../../shared/native-hr/organization-picker';
import { PickerStatus } from '../../../shared/native-hr/picker-status';
import { useNativeCollection } from '../../../shared/native-hr/use-native-resource';
import { berlinMonth } from '../../../shared/time/calendar-defaults';
import { formatMonth } from '../../../shared/time/format';
import { MonthField } from '../../../shared/time/month-field';
import { CreateRoster } from './create-roster';
import { RosterDetailView } from './roster-detail';
import { canWrite, isHrRole, monthRange, periodDays, periodText } from './roster-model';

function listPath(unitId: string, month: string, status: string) {
  const query = new URLSearchParams({ organizationUnitId: unitId, ...monthRange(month) });
  if (status) query.set('status', status);
  return `/v1/rosters?${query.toString()}`;
}

/** Keeps the open roster in the address, so that reloading the page finds it again. */
function remember(id: string | null) {
  window.history.replaceState(null, '', id ? `?roster=${encodeURIComponent(id)}` : '?');
}

export function UnitPlan({
  profile,
  initialId,
}: {
  profile: UserProfile;
  initialId: string | null;
}) {
  const t = useTranslations('pages.roster');
  const [unitId, setUnit] = useState<string>(profile.organizationUnitId);
  const [month, setMonth] = useState(() => berlinMonth(new Date()));
  const [status, setStatus] = useState('');
  const [selectedId, setSelected] = useState(initialId);
  const [version, setVersion] = useState(0);
  const [message, setMessage] = useState<string | null>(null);

  function open(id: string | null) {
    setSelected(id);
    remember(id);
  }
  function changed(text: string) {
    setMessage(text);
    setVersion((value) => value + 1);
  }

  return (
    <>
      <div className="cq-block-row">
        {isHrRole(profile.role) ? (
          <OrganizationPicker
            idEntry
            value={unitId}
            onChange={(id) => {
              setUnit(id);
              open(null);
            }}
          />
        ) : null}
        <MonthField
          label={t('plan.month')}
          value={month}
          onChange={(next) => {
            setMonth(next);
            open(null);
          }}
        />
        {profile.role === 'TEAM_LEAD' ? null : (
          <FormField label={t('plan.state')}>
            <select value={status} onChange={(event) => setStatus(event.target.value)}>
              <option value="">{t('plan.allStates')}</option>
              {['DRAFT', 'PUBLISHED', 'CLOSED'].map((value) => (
                <option key={value} value={value}>
                  {t(`status.${value}`)}
                </option>
              ))}
            </select>
          </FormField>
        )}
      </div>
      <StatusBanner message={message} />
      {unitId ? (
        <RosterList
          key={version}
          path={listPath(unitId, month, status)}
          month={month}
          selectedId={selectedId}
          onSelect={(id) => {
            setMessage(null);
            open(id);
          }}
        />
      ) : (
        <p>{t('plan.noUnit')}</p>
      )}
      {selectedId ? (
        <RosterDetailView
          key={selectedId}
          id={selectedId}
          profile={profile}
          onChanged={changed}
          onDeleted={(text) => {
            open(null);
            changed(text);
          }}
        />
      ) : null}
      {unitId && canWrite(profile.role, profile.organizationUnitId, unitId) ? (
        <CreateRoster
          unitId={unitId}
          onCreated={(roster, text) => {
            setMonth(periodDays(roster).first.slice(0, 7));
            setStatus('');
            open(roster.id);
            changed(text);
          }}
        />
      ) : null}
    </>
  );
}

function RosterList({
  path,
  month,
  selectedId,
  onSelect,
}: {
  path: string;
  month: string;
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const t = useTranslations('pages.roster');
  const locale = useLocale();
  const list = useNativeCollection(path, RosterPageSchema);
  return (
    <section aria-labelledby="roster-list">
      <h2 id="roster-list">{t('plan.list')}</h2>
      <PickerStatus phase={list.phase} empty={false} onReload={list.load} />
      <StatusBanner error={list.error && list.data ? list.error : null} />
      {list.data && !list.data.items.length ? (
        <p>{t('plan.empty', { month: formatMonth(month, locale) })}</p>
      ) : null}
      <RosterButtons items={list.data?.items ?? []} selectedId={selectedId} onSelect={onSelect} />
      {list.data?.nextCursor ? (
        <button type="button" className="cq-btn-secondary" onClick={() => void list.more()}>
          {t('more')}
        </button>
      ) : null}
    </section>
  );
}

function RosterButtons({
  items,
  selectedId,
  onSelect,
}: {
  items: RosterSummary[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const t = useTranslations('pages.roster');
  const locale = useLocale();
  return (
    <ul className="cq-request-list">
      {items.map((roster) => (
        <li key={roster.id}>
          <button
            type="button"
            aria-current={roster.id === selectedId ? 'true' : undefined}
            onClick={() => onSelect(roster.id)}
          >
            <strong>{periodText(roster, locale)}</strong>
            <small>{t(`status.${roster.status}`)}</small>
            <small>{t('plan.shiftCount', { count: roster.shiftCount })}</small>
          </button>
        </li>
      ))}
    </ul>
  );
}
