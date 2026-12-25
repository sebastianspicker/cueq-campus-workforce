/** Names a failure for the log. Messages stay out, because they can contain secrets or row data. */
export function errorReason(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown error';
  const code: unknown = Reflect.get(error, 'code');
  return typeof code === 'string' ? `${error.constructor.name} ${code}` : error.constructor.name;
}
