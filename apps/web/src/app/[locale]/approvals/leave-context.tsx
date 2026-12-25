'use client';

/** What somebody deciding about leave wants to know: the days left and who else is away. */
import {
  LeaveBalanceSchema,
  PlanningConflictsSchema,
  TeamCalendarEntrySchema,
  type PlanningConflicts,
  type WorkflowFacts,
  type WorkflowInboxItem,
} from '@cueq/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { useNativeResource } from '../../../shared/native-hr/use-native-resource';
import { formatDateTime, formatDayRange } from '../../../shared/time/format';

type LeaveFacts = Extract<WorkflowFacts, { type: 'LEAVE_REQUEST' }>;
type Conflicts = { data: PlanningConflicts | null; error: string | null };
const EntriesSchema = TeamCalendarEntrySchema.array();

function DaysLeft({ item, year }: { item: WorkflowInboxItem; year: string }) {
  const t = useTranslations('pages.approvals');
  const query = new URLSearchParams({ personId: item.subjectPersonId ?? item.requesterId, year });
  if (item.assignmentId) query.set('assignmentId', item.assignmentId);
  const { data } = useNativeResource(`/v1/leave-balance?${query}`, LeaveBalanceSchema);
  if (!data) return null;
  return (
    <div>
      <dt>{t('daysLeft', { year })}</dt>
      <dd>{t('days', { days: data.available })}</dd>
    </div>
  );
}

/** The team calendar answers at most this many days at once. */
const CALENDAR_DAYS = 93;

function AlsoAway({
  item,
  facts,
  conflicts,
}: {
  item: WorkflowInboxItem;
  facts: LeaveFacts;
  conflicts: Conflicts;
}) {
  const t = useTranslations('pages.approvals');
  const tooLong =
    (Date.parse(facts.endDate) - Date.parse(facts.startDate)) / 86_400_000 >= CALENDAR_DAYS;
  // Without the answer whether the calendar covers the unit, a list of names would mislead.
  const reason = !conflicts.data
    ? conflicts.error && 'awayFailed'
    : !conflicts.data.unitCalendarVisible
      ? 'awayHidden'
      : tooLong && 'awayTooLong';
  if (reason === null || (!conflicts.data && !reason)) return null;
  return (
    <div>
      <dt>{t('alsoAway')}</dt>
      <dd>{reason ? t(reason) : <AwayList item={item} facts={facts} />}</dd>
    </div>
  );
}

function AwayList({ item, facts }: { item: WorkflowInboxItem; facts: LeaveFacts }) {
  const t = useTranslations('pages.approvals');
  const locale = useLocale();
  const { data, error } = useNativeResource(
    `/v1/calendar/team?start=${facts.startDate}&end=${facts.endDate}`,
    EntriesSchema,
  );
  if (!data) return error ? t('awayFailed') : null;
  const subject = item.subjectPersonId ?? item.requesterId;
  const others = data.filter((entry) => entry.personId !== subject);
  if (!others.length) return t('nobodyAway');
  return (
    <ul className="cq-plain-list">
      {others.map((entry) => (
        <li key={`${entry.id}:${entry.startDate}`}>
          {t(entry.status === 'REQUESTED' ? 'awayRequested' : 'away', {
            name: entry.personName,
            range: formatDayRange(entry.startDate, entry.endDate, locale),
          })}
        </li>
      ))}
    </ul>
  );
}

/** Shifts and on-call duty that somebody else would have to take over. */
function PlannedWork({ data }: { data: PlanningConflicts | null }) {
  const t = useTranslations('pages.approvals');
  const locale = useLocale();
  if (!data) return null;
  const planned = [
    ...data.shifts.map((shift) => ({ ...shift, key: shift.shiftId, text: 'plannedShift' })),
    ...data.onCallRotations.map((duty) => ({
      ...duty,
      key: duty.rotationId,
      text: 'plannedOnCall',
    })),
  ];
  return (
    <div>
      <dt>{t('planned')}</dt>
      <dd>
        {planned.length ? (
          <ul className="cq-plain-list">
            {planned.map((entry) => (
              <li key={entry.key}>
                {t(entry.text, {
                  unit: entry.organizationUnitName,
                  from: formatDateTime(entry.startTime, locale),
                  to: formatDateTime(entry.endTime, locale),
                })}
              </li>
            ))}
          </ul>
        ) : (
          t('nothingPlanned')
        )}
      </dd>
    </div>
  );
}

export function LeaveContext({ item, facts }: { item: WorkflowInboxItem; facts: LeaveFacts }) {
  if (facts.takesDaysBack) return null;
  return <Surroundings item={item} facts={facts} />;
}

function Surroundings({ item, facts }: { item: WorkflowInboxItem; facts: LeaveFacts }) {
  const conflicts = useNativeResource(
    `/v1/absences/${item.entityId}/planning-conflicts`,
    PlanningConflictsSchema,
  );
  return (
    <>
      {facts.absenceType === 'ANNUAL_LEAVE' ? (
        <DaysLeft item={item} year={facts.startDate.slice(0, 4)} />
      ) : null}
      <AlsoAway item={item} facts={facts} conflicts={conflicts} />
      <PlannedWork data={conflicts.data} />
    </>
  );
}
