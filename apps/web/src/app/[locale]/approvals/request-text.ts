/** Requests in words: what is asked for, in one line and as facts. */
import type { WorkflowInboxItem } from '@cueq/contracts';
import type { useTranslations } from 'next-intl';
import {
  formatDay,
  formatDayRange,
  formatHours,
  formatMonth,
  formatNumber,
  formatSpan,
} from '../../../shared/time/format';

export type TranslationFn = ReturnType<typeof useTranslations>;
type Facts = NonNullable<WorkflowInboxItem['facts']>;
type FactsOf<T extends Facts['type']> = Extract<Facts, { type: T }>;

/** A month by name when the period is one, else its first and last day. */
export function formatPeriod(start: string, end: string, locale: string): string {
  const month = formatMonth(new Date(Date.parse(start) + 43_200_000).toISOString(), locale);
  const lastMonth = formatMonth(new Date(Date.parse(end) - 43_200_000).toISOString(), locale);
  const days = (Date.parse(end) - Date.parse(start)) / 86_400_000;
  return month === lastMonth && days > 27 ? month : formatDayRange(start, end, locale);
}

const lines: {
  [T in Facts['type']]: (
    t: TranslationFn,
    kind: TranslationFn,
    facts: FactsOf<T>,
    locale: string,
  ) => string;
} = {
  LEAVE_REQUEST: (t, kind, facts, locale) =>
    facts.takesDaysBack
      ? t('line.takeBack', {
          kind: kind(facts.absenceType),
          range: formatDayRange(facts.takesDaysBack.from, facts.takesDaysBack.to, locale),
        })
      : t('line.leave', {
          kind: kind(facts.absenceType),
          range: formatDayRange(facts.startDate, facts.endDate, locale),
        }),
  BOOKING_CORRECTION: (t, _kind, facts, locale) => {
    const booking = facts.after ?? facts.before;
    if (!booking) return t('type.BOOKING_CORRECTION');
    // Without an earlier state there was no booking yet.
    return t(facts.before ? 'line.correction' : 'line.missing', {
      span: formatSpan(booking.startTime, booking.endTime, locale),
    });
  },
  SHIFT_SWAP: (t, _kind, facts, locale) =>
    facts.shift
      ? t('line.swap', { span: formatSpan(facts.shift.startTime, facts.shift.endTime, locale) })
      : t('type.SHIFT_SWAP'),
  OVERTIME_APPROVAL: (t, _kind, facts, locale) =>
    t('line.overtime', {
      hours: formatHours(facts.hours),
      period: formatPeriod(facts.periodStart, facts.periodEnd, locale),
    }),
  POST_CLOSE_CORRECTION: (t, _kind, facts, locale) =>
    facts.periodStart
      ? t('line.postClose', {
          month: formatMonth(
            new Date(Date.parse(facts.periodStart) + 43_200_000).toISOString(),
            locale,
          ),
          unit: facts.organizationUnitName ?? t('allUnits'),
        })
      : t('type.POST_CLOSE_CORRECTION'),
};

/** What is asked for, without the name of the person. */
export function requestLine(
  t: TranslationFn,
  kind: TranslationFn,
  item: Pick<WorkflowInboxItem, 'type' | 'facts'>,
  locale: string,
): string {
  const { facts } = item;
  if (!facts) return t(`type.${item.type}`);
  // The table is keyed by the discriminator, which TypeScript cannot follow through the lookup.
  const line = lines[facts.type] as (
    t: TranslationFn,
    kind: TranslationFn,
    facts: Facts,
    locale: string,
  ) => string;
  return line(t, kind, facts, locale);
}

/** Whose request it is: the person concerned, who may differ from the one who filed it. */
export function requestPerson(item: Pick<WorkflowInboxItem, 'subjectName' | 'requesterName'>) {
  return item.subjectName ?? item.requesterName ?? '';
}

type Fact = [label: string, value: string];

function leaveFacts(
  t: TranslationFn,
  kind: TranslationFn,
  facts: FactsOf<'LEAVE_REQUEST'>,
  locale: string,
) {
  const list: Fact[] = [
    [t('fact.kind'), kind(facts.absenceType)],
    [t('fact.days'), formatDayRange(facts.startDate, facts.endDate, locale)],
  ];
  if (facts.takesDaysBack)
    list.push([
      t('fact.takeBack'),
      formatDayRange(facts.takesDaysBack.from, facts.takesDaysBack.to, locale),
    ]);
  if (facts.days !== null) list.push([t('fact.workingDays'), formatNumber(facts.days, locale)]);
  return list;
}

function correctionFacts(t: TranslationFn, facts: FactsOf<'BOOKING_CORRECTION'>, locale: string) {
  const show = (booking: NonNullable<typeof facts.before>) => {
    const span = formatSpan(booking.startTime, booking.endTime, locale);
    const open = booking.endTime ? span : t('openEnd', { span });
    return booking.timeTypeCode && t.has(`timeType.${booking.timeTypeCode}`)
      ? `${open}, ${t(`timeType.${booking.timeTypeCode}`)}`
      : open;
  };
  const list: Fact[] = [];
  if (facts.before) list.push([t('fact.before'), show(facts.before)]);
  if (facts.after) list.push([t(facts.before ? 'fact.after' : 'fact.missing'), show(facts.after)]);
  return list;
}

export function requestFacts(
  t: TranslationFn,
  kind: TranslationFn,
  item: WorkflowInboxItem,
  locale: string,
): Fact[] {
  const { facts } = item;
  switch (facts?.type) {
    case 'LEAVE_REQUEST':
      return leaveFacts(t, kind, facts, locale);
    case 'BOOKING_CORRECTION':
      return correctionFacts(t, facts, locale);
    case 'SHIFT_SWAP':
      return [
        ...(facts.shift
          ? [
              [
                t('fact.shift'),
                formatSpan(facts.shift.startTime, facts.shift.endTime, locale),
              ] satisfies Fact,
            ]
          : []),
        [t('fact.from'), facts.from.name ?? t('unknownPerson')],
        [t('fact.to'), facts.to.name ?? t('unknownPerson')],
      ];
    case 'OVERTIME_APPROVAL':
      return [
        [t('fact.period'), formatPeriod(facts.periodStart, facts.periodEnd, locale)],
        [t('fact.hours'), formatHours(facts.hours)],
        ...(facts.approvedHours > 0
          ? [[t('fact.approvedHours'), formatHours(facts.approvedHours)] satisfies Fact]
          : []),
      ];
    case 'POST_CLOSE_CORRECTION':
      return [[t('fact.what'), requestLine(t, kind, item, locale)]];
    default:
      return [];
  }
}

export interface Station {
  key: string;
  state: 'done' | 'current' | 'stopped';
  title: string;
  detail: string;
}

const OPEN = new Set(['SUBMITTED', 'PENDING', 'ESCALATED']);

export function isOpen(item: Pick<WorkflowInboxItem, 'status'>): boolean {
  return OPEN.has(item.status);
}

/** The way of a request so far, and where it is now. */
export function requestStations(
  t: TranslationFn,
  item: WorkflowInboxItem,
  locale: string,
): Station[] {
  const stations: Station[] = item.history.map((step, index) => ({
    key: `${step.step}-${step.at}-${index}`,
    state: step.step === 'REJECTED' || step.step === 'CANCELLED' ? 'stopped' : 'done',
    title: t(`station.${step.step}`, { name: step.personName ?? t('unknownPerson') }),
    detail: formatDay(step.at, locale),
  }));
  if (isOpen(item))
    stations.push({
      key: 'now',
      state: 'current',
      title: t('station.WAITING', { name: item.approverName ?? t('hrOffice') }),
      detail: item.dueAt ? dueText(t, item, locale) : '',
    });
  return stations;
}

export function dueText(
  t: TranslationFn,
  item: Pick<WorkflowInboxItem, 'dueAt' | 'isOverdue'>,
  locale: string,
): string {
  if (!item.dueAt) return '';
  return t(item.isOverdue ? 'overdueSince' : 'dueBy', { day: formatDay(item.dueAt, locale) });
}
