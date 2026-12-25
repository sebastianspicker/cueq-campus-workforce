/** Contracts for registering time terminals; a terminal must be registered before it can import. */
import { z } from 'zod';
import { DateTimeSchema, IdSchema } from './common.js';

export const RegisterTerminalDeviceSchema = z
  .object({
    terminalId: z.string().trim().min(1).max(100),
    name: z.string().trim().min(1).max(200).optional(),
  })
  .strict();

export const UpdateTerminalDeviceSchema = z.object({ isActive: z.boolean() }).strict();

export const TerminalDeviceSchema = z.object({
  id: IdSchema,
  terminalId: z.string(),
  name: z.string().nullable(),
  isActive: z.boolean(),
  lastSeenAt: DateTimeSchema.nullable(),
  lastErrorCount: z.number().int(),
  createdAt: DateTimeSchema,
});
export type TerminalDevice = z.infer<typeof TerminalDeviceSchema>;
