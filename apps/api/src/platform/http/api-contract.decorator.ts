/** Describes a route from the Zod schemas it parses and answers with. It never validates. */
import { applyDecorators, RequestMethod } from '@nestjs/common';
import { HTTP_CODE_METADATA, METHOD_METADATA } from '@nestjs/common/constants.js';
import { ApiBody, ApiQuery, ApiResponse } from '@nestjs/swagger';
import type { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface.js';
import type { z } from 'zod';
import { zodOpenApiSchema } from './openapi/zod-schema.js';

type Contract = { body?: z.ZodType; query?: z.ZodType; response?: z.ZodType };

/** Must stand above the route decorator, so that the success status is already known. */
export function ApiContract({ body, query, response }: Contract): MethodDecorator {
  return (target, propertyKey, descriptor) => {
    const handler = descriptor.value as object;
    const method = Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod | undefined;
    if (method === undefined) throw new Error('@ApiContract() goes above the route decorator.');

    const decorators: MethodDecorator[] = [];
    if (body) {
      // A body that may be left out: the pipe turns nothing into an empty object.
      const required = !body.safeParse({}).success && !body.safeParse(undefined).success;
      decorators.push(ApiBody({ required, schema: zodOpenApiSchema(body, 'input') }));
    }
    if (query) decorators.push(...queryParameters(zodOpenApiSchema(query, 'input')));
    if (response) {
      const status =
        (Reflect.getMetadata(HTTP_CODE_METADATA, handler) as number | undefined) ??
        (method === RequestMethod.POST ? 201 : 200);
      decorators.push(ApiResponse({ status, schema: zodOpenApiSchema(response, 'output') }));
    }
    applyDecorators(...decorators)(target, propertyKey, descriptor);
  };
}

/** One query parameter per property; intersections contribute the properties of both sides. */
function queryParameters(schema: SchemaObject): MethodDecorator[] {
  if (schema.allOf) return (schema.allOf as SchemaObject[]).flatMap(queryParameters);
  if (!schema.properties) throw new Error('A query contract must be an object schema.');
  return Object.entries(schema.properties).map(([name, value]) =>
    ApiQuery({
      name,
      required: schema.required?.includes(name) ?? false,
      schema: value as SchemaObject,
    }),
  );
}
