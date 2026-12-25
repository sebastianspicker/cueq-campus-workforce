/** Request-validation adapter that translates Zod failures into stable API 400 responses. */
import type { PipeTransform } from '@nestjs/common';
import { BadRequestException } from '@nestjs/common';
import type { ZodType, ZodError } from 'zod';

/**
 * NestJS pipe that validates and transforms the incoming payload using a Zod schema.
 *
 * Usage at the controller level:
 * ```ts
 * @Post()
 * create(@Body(new ZodValidationPipe(CreateBookingSchema)) payload: CreateBooking) { ... }
 * ```
 *
 * On validation failure, throws a 400 BadRequestException with structured issue details.
 */
export class ZodValidationPipe<T> implements PipeTransform<unknown, T> {
  constructor(private readonly schema: ZodType<T, unknown>) {}

  transform(value: unknown): T {
    const result = this.schema.safeParse(value ?? {});

    if (result.success) {
      return result.data;
    }

    const zodError = result.error as ZodError;
    const details = zodError.issues.map((issue) => issue.message);
    throw new BadRequestException({
      statusCode: 400,
      error: 'Validation Error',
      message: details.join('; '),
      details,
      issues: zodError.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    });
  }
}

/** Validate service entrypoints that are also called outside HTTP controllers. */
export function parseRequest<T>(schema: ZodType<T, unknown>, input: unknown): T {
  return new ZodValidationPipe(schema).transform(input);
}
