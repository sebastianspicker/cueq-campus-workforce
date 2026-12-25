/** Serialization of instants. */
/** Serialize a date to the canonical ISO instant used by domain outputs. */
export function toIso(date = new Date()): string {
  return date.toISOString();
}
