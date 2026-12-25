/** Last-resort database-error translator that prevents Prisma internals from reaching API clients. */
import type { ArgumentsHost, ExceptionFilter } from '@nestjs/common';
import { Catch, HttpStatus, Logger } from '@nestjs/common';
import { Prisma } from '@cueq/database';

type ErrorAnswer = {
  statusCode: HttpStatus;
  error: string;
  code?: string;
  message: string;
  retryable?: true;
};

const BUSY: ErrorAnswer = {
  statusCode: HttpStatus.SERVICE_UNAVAILABLE,
  error: 'Service Unavailable',
  code: 'DATABASE_BUSY',
  message: 'The database is busy and nothing was saved. Wait a moment and try again.',
  retryable: true,
};

const ANSWERS = new Map<string, ErrorAnswer>([
  [
    'P2002',
    {
      statusCode: HttpStatus.CONFLICT,
      error: 'Conflict',
      code: 'RECORD_ALREADY_EXISTS',
      message: 'An entry with these details already exists. Change them, for example the code.',
    },
  ],
  [
    'P2003',
    {
      statusCode: HttpStatus.BAD_REQUEST,
      error: 'Bad Request',
      message: 'A referenced related record does not exist.',
    },
  ],
  [
    'P2025',
    {
      statusCode: HttpStatus.NOT_FOUND,
      error: 'Not Found',
      message: 'The requested record was not found.',
    },
  ],
  [
    'P2034',
    {
      statusCode: HttpStatus.CONFLICT,
      error: 'Conflict',
      code: 'WRITE_CONFLICT',
      message: 'Someone else changed the same data and nothing was saved. Try again.',
      retryable: true,
    },
  ],
  // No free connection in the pool, and a transaction that could not start or ran out of time.
  ['P2024', BUSY],
  ['P2028', BUSY],
]);

const UNEXPECTED: ErrorAnswer = {
  statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
  error: 'Internal Server Error',
  message: 'An unexpected database error occurred.',
};

/**
 * Safety-net filter for unhandled Prisma exceptions.
 *
 * Some services check for existing records first, but two requests can still
 * pass that check together. This filter turns the resulting database error into
 * a client error without leaking Prisma's text.
 */
@Catch(Prisma.PrismaClientKnownRequestError)
export class PrismaExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(PrismaExceptionFilter.name);

  catch(exception: Prisma.PrismaClientKnownRequestError, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse<{
      status: (code: number) => { json: (payload: unknown) => void };
    }>();
    const answer = ANSWERS.get(exception.code) ?? UNEXPECTED;
    const text = `Unhandled Prisma error ${exception.code}: ${exception.message.split('\n').pop()}`;
    if (answer.statusCode >= 500) this.logger.error(text);
    else this.logger.warn(text);

    response.status(answer.statusCode).json(answer);
  }
}
