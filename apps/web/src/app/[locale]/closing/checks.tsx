'use client';

/** What was checked before payroll: open points first, with the people they concern. */
import { useState } from 'react';
import { ClosingChecklistFindingPageSchema, type ClosingChecklistResponse } from '@cueq/contracts';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { StatusBadge } from '../../../components/StatusBadge';
import { StatusBanner } from '../../../components/StatusBanner';
import { useNativeResource } from '../../../shared/native-hr/use-native-resource';
import { addCalendarDays } from '../../../shared/time/calendar-defaults';
import { formatDateTime, formatDayRange } from '../../../shared/time/format';

type Item = ClosingChecklistResponse['items'][number];
type Finding = NonNullable<Item['findings']>[number];

const isOpen = (item: Item) => item.status !== 'RESOLVED';
const blocks = (item: Item) => item.severity === 'ERROR';

/** Open points by weight; the order within each group stays the API's. */
export function openChecks(items: Item[]): Item[] {
  const open = items.filter(isOpen);
  return [...open.filter(blocks), ...open.filter((item) => !blocks(item))];
}

export function Checks({
  periodId,
  items,
  locale,
}: {
  periodId: string;
  items: Item[];
  locale: string;
}) {
  const t = useTranslations('pages.closing');
  const open = openChecks(items);
  const passed = items.filter((item) => !isOpen(item));
  const name = ({ code, label }: Item) => (t.has(`check.${code}`) ? t(`check.${code}`) : label);
  return (
    <section aria-labelledby="checks-title">
      <h3 id="checks-title">{t('checksTitle')}</h3>
      {open.length ? (
        <ul className="cq-checks">
          {open.map((item) => (
            <li key={item.code}>
              <h4>{name(item)}</h4>
              <StatusBadge
                status={item.severity}
                state={blocks(item) ? 'error' : 'waiting'}
                label={t(blocks(item) ? 'blocks' : 'hint')}
              />
              <p>
                {t.has(`found.${item.code}`)
                  ? t(`found.${item.code}`, { count: item.count })
                  : item.details}{' '}
                {t.has(`remedy.${item.code}`) ? t(`remedy.${item.code}`) : null}
              </p>
              {item.findings?.length ? (
                <Findings periodId={periodId} item={item} locale={locale} />
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {passed.length ? (
        <p>{t('passed', { names: passed.map(name).join(', '), count: passed.length })}</p>
      ) : null}
    </section>
  );
}

function Findings({ periodId, item, locale }: { periodId: string; item: Item; locale: string }) {
  const t = useTranslations('pages.closing');
  const [all, setAll] = useState(false);
  const first = item.findings ?? [];
  return (
    <details>
      <summary>{t('showAffected')}</summary>
      {all ? (
        <AllFindings
          path={`/v1/closing-periods/${periodId}/checklist/${item.code}/findings`}
          first={first}
          locale={locale}
        />
      ) : (
        <>
          <FindingList findings={first} locale={locale} />
          {item.count > first.length ? (
            <button type="button" className="cq-btn-secondary" onClick={() => setAll(true)}>
              {t('showAll', { count: item.count })}
            </button>
          ) : null}
        </>
      )}
    </details>
  );
}

function AllFindings({ path, first, locale }: { path: string; first: Finding[]; locale: string }) {
  const t = useTranslations('pages.closing');
  const { data, error, refreshing, load } = useNativeResource(
    path,
    ClosingChecklistFindingPageSchema,
  );
  return (
    <>
      <FindingList findings={data?.items ?? first} locale={locale} />
      <StatusBanner error={error} />
      {data?.nextCursor ? (
        <button
          type="button"
          className="cq-btn-secondary"
          disabled={refreshing}
          onClick={() =>
            void load(data.nextCursor, (old, next) => ({
              ...next,
              items: [...old.items, ...next.items],
            }))
          }
        >
          {t('more')}
        </button>
      ) : null}
    </>
  );
}

function FindingList({ findings, locale }: { findings: Finding[]; locale: string }) {
  const t = useTranslations('pages.closing');
  return (
    <ul className="cq-finding-list">
      {groupFindings(findings).map(({ finding, days }, index) => (
        <li key={`${finding.reason}-${finding.bookingId ?? finding.workflowId ?? ''}-${index}`}>
          {finding.personName ? <strong>{finding.personName}</strong> : null}
          <span>
            {t.has(`reasonFor.${finding.reason}`)
              ? t(`reasonFor.${finding.reason}`)
              : finding.message}
            {days.length ? `, ${formatDays(days, locale)}` : findingTime(finding, locale)}
          </span>
          {finding.workflowId ? (
            <Link href={`/${locale}/approvals?request=${finding.workflowId}`}>
              {t('toRequest')}
            </Link>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/** One entry per person and reason: twenty days without an entry are one thing to ask about. */
export function groupFindings(findings: Finding[]): Array<{ finding: Finding; days: string[] }> {
  const groups: Array<{ finding: Finding; days: string[] }> = [];
  for (const finding of findings) {
    const { day, personId, reason, from, workflowId } = finding;
    const same = groups.find(
      (group) =>
        group.days.length > 0 &&
        group.finding.personId === personId &&
        group.finding.reason === reason,
    );
    if (day && !from && !workflowId && personId && same) same.days.push(day);
    else groups.push({ finding, days: day && !from ? [day] : [] });
  }
  return groups;
}

/** "3.–6. März 2026, 9. März 2026": days in a row become one range. */
export function formatDays(days: string[], locale: string): string {
  const ranges: Array<[string, string]> = [];
  for (const day of [...new Set(days)].sort()) {
    const last = ranges.at(-1);
    if (last && addCalendarDays(last[1], 1) === day) last[1] = day;
    else ranges.push([day, day]);
  }
  return ranges.map(([from, to]) => formatDayRange(from, to, locale)).join(', ');
}

/** ", 1.–31. März 2026" for whole days, else ", 12. März 2026, 08:00 – …" behind the reason. */
export function findingTime({ day, from, to }: Finding, locale: string): string {
  if (day) return `, ${formatDays([day], locale)}`;
  if (!from) return '';
  if (from.endsWith('T00:00:00.000Z') && to) {
    // An end at midnight is the start of the next section, not one more day.
    const last = new Date(Date.parse(to) - 1).toISOString();
    return `, ${formatDayRange(from, last, locale)}`;
  }
  return `, ${formatDateTime(from, locale)}${to ? ` – ${formatDateTime(to, locale)}` : ''}`;
}
