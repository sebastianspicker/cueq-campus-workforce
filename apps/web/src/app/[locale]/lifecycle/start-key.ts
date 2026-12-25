/** A checklist that was cancelled this often for one date is not started again. */
const ATTEMPTS = 20;

/**
 * One checklist per template, appointment and date: sending the same start twice changes nothing.
 * A cancelled checklist keeps its key, so starting it again takes the next one. The keys are
 * numbered, so a later start finds the checklist that is running under one of them.
 */
export async function startOnce<T extends { status: string }>(
  send: (eventKey: string) => Promise<T | undefined>,
  baseDate: string,
): Promise<T | undefined> {
  const key = `manual:${baseDate}`;
  let result = await send(key);
  for (let next = 2; result?.status === 'CANCELLED' && next <= ATTEMPTS; next += 1) {
    result = await send(`${key}:${next}`);
  }
  return result;
}
