/** Shared constants used by otherwise independent core-domain calculations. */
/**
 * Time-type categories that count as working time everywhere: time accounts, working-time rules,
 * roster comparison and the week page. TRAVEL is missing on purpose: how much of a business trip
 * counts is a collective-agreement question the software does not answer.
 */
export const WORKING_TIME_CATEGORIES = [
  'WORK',
  'DEPLOYMENT',
  'HOME_OFFICE',
  'TRAINING',
  'ERRAND',
] as const;

const WORKING_TIME: ReadonlySet<string> = new Set(WORKING_TIME_CATEGORIES);

/** Whether time booked in this category is working time. */
export function isWorkingTimeCategory(category: string): boolean {
  return WORKING_TIME.has(category);
}
