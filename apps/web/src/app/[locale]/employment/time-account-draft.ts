import { SplitTimeAccountSchema, type TimeAccount } from '@cueq/contracts';

export const hourFields = ['targetHours', 'actualHours', 'overtimeHours'] as const;
export type SegmentHours = Record<(typeof hourFields)[number], string>;
export interface SplitDraft {
  /** The first day of every segment after the first. */
  cuts: string[];
  /** One more than `cuts`. */
  segments: SegmentHours[];
  reason: string;
}

const emptyHours = (): SegmentHours => ({ targetHours: '', actualHours: '', overtimeHours: '' });
export const emptySplit = (): SplitDraft => ({
  cuts: [''],
  segments: [emptyHours(), emptyHours()],
  reason: '',
});
export const addSegment = (draft: SplitDraft): SplitDraft => ({
  ...draft,
  cuts: [...draft.cuts, ''],
  segments: [...draft.segments, emptyHours()],
});
export const removeSegment = (draft: SplitDraft): SplitDraft => ({
  ...draft,
  cuts: draft.cuts.slice(0, -1),
  segments: draft.segments.slice(0, -1),
});

const round = (value: number) => Math.round(value * 100) / 100;
/** First and last calendar day an account covers. */
export function accountDays(account: Pick<TimeAccount, 'periodStart' | 'periodEnd'>) {
  // The bounds are UTC dates: an account ends at 23:59:59 or where the next one begins.
  const last = new Date(Date.parse(account.periodEnd) - 1).toISOString().slice(0, 10);
  return { first: account.periodStart.slice(0, 10), last };
}

/** Hours still to be handed out; all zero when the segments add up to the account. */
export function remaining(account: TimeAccount, segments: SegmentHours[]) {
  const left = (key: (typeof hourFields)[number]) =>
    round(account[key] - segments.reduce((sum, segment) => sum + Number(segment[key]), 0));
  return {
    targetHours: left('targetHours'),
    actualHours: left('actualHours'),
    overtimeHours: left('overtimeHours'),
  };
}

export type SplitProblem = 'missing' | 'days' | 'sums' | 'reason';

export function splitAccountPayload(account: TimeAccount, draft: SplitDraft) {
  if (draft.segments.some((segment) => hourFields.some((key) => segment[key].trim() === '')))
    return { problem: 'missing' as const };
  const { first, last } = accountDays(account);
  const inOrder = draft.cuts.every(
    (cut, index) => cut > (draft.cuts[index - 1] ?? first) && cut <= last,
  );
  if (!inOrder) return { problem: 'days' as const };
  if (Object.values(remaining(account, draft.segments)).some((hours) => hours !== 0))
    return { problem: 'sums' as const };
  const bounds = [
    account.periodStart,
    // Midnight UTC, like the ends of months and terms, so that a split fits a change of terms.
    ...draft.cuts.map((day) => `${day}T00:00:00.000Z`),
    account.periodEnd,
  ];
  const body = SplitTimeAccountSchema.safeParse({
    expectedUpdatedAt: account.updatedAt,
    reason: draft.reason,
    segments: draft.segments.map((segment, index) => ({
      periodStart: bounds[index],
      periodEnd: bounds[index + 1],
      targetHours: Number(segment.targetHours),
      actualHours: Number(segment.actualHours),
      balance: round(Number(segment.actualHours) - Number(segment.targetHours)),
      overtimeHours: Number(segment.overtimeHours),
    })),
  });
  return body.success ? { body: body.data } : { problem: 'reason' as const };
}
