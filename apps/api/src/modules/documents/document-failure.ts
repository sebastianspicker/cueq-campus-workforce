/** Names a storage failure for logs and audit without repeating paths or content. */
export function documentFailureCode(error: unknown): string {
  const { code, message, name } = (error ?? {}) as NodeJS.ErrnoException;
  if (code) return code;
  return /^DOCUMENT_[A-Z_]+$/.test(message ?? '') ? message : (name ?? 'UNKNOWN');
}
