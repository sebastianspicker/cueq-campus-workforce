/** Short, stable reason for a failed background step; never contains personal data. */
import { HttpException } from '@nestjs/common';

export function lifecycleFailureCode(error: unknown): string {
  if (error instanceof HttpException) {
    const response = error.getResponse();
    const code = typeof response === 'object' ? Reflect.get(response, 'code') : null;
    return typeof code === 'string' ? code : `HTTP_${error.getStatus()}`;
  }
  // Prisma errors carry a documented code such as P2028.
  const code = error instanceof Error ? Reflect.get(error, 'code') : null;
  return typeof code === 'string' ? code : 'UNEXPECTED_ERROR';
}
