/** OpenAPI projection of the pinned Zod contracts; runtime refinements remain server enforced. */
import type { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface.js';
import { z } from 'zod';

/** `input` describes what a client sends, `output` what the server answers. */
export function zodOpenApiSchema(schema: z.ZodType, io: 'input' | 'output'): SchemaObject {
  return z.toJSONSchema(schema, {
    target: 'openapi-3.0',
    io,
    // Answers are not stripped to their contract, so they must not promise to have nothing else.
    override: ({ jsonSchema }) => {
      if (io === 'output' && jsonSchema.additionalProperties === false)
        delete jsonSchema.additionalProperties;
    },
  }) as SchemaObject;
}
