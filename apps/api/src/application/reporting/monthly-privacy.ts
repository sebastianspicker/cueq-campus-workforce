/** The one rule that decides whether an absence or project total may be shown. */

/** Who contributed: everyone, and everyone but the reader, who knows their own share. */
export type ContributorCount = { everyone: number; others: number };

export function identifiesFewPeople({ everyone, others }: ContributorCount, minGroupSize: number) {
  return everyone > 0 && others < minGroupSize;
}

/**
 * One small month hides the whole range. Shown range totals are then always sums of months that
 * may be shown on their own, so subtracting one report from another reveals nothing new.
 */
export function rangeIsSuppressed(months: ContributorCount[], minGroupSize: number) {
  return months.some((month) => identifiesFewPeople(month, minGroupSize));
}
