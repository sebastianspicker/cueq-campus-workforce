/** Runtime contracts shared by structured and CSV-backed terminal imports. */
import { z } from 'zod';
import { MAX_BOOKING_DURATION_MS } from '@cueq/contracts';

// Accepts UTC offsets and normalizes to a UTC ISO instant.
const utcInstant = z.iso
  .datetime({ offset: true })
  .transform((value) => new Date(value).toISOString());
const MAX_HEARTBEAT_DETAILS_BYTES = 4096;
const POSTGRES_INT4_MAX = 2_147_483_647;

export const TerminalRecordSchema = z
  .object({
    personId: z.string().cuid().optional(),
    personExternalId: z.string().trim().min(1).max(200).optional(),
    assignmentId: z.string().cuid().optional(),
    timeTypeCode: z.string().min(1),
    startTime: utcInstant,
    endTime: utcInstant.optional(),
    note: z.string().max(1000).optional(),
  })
  .refine((record) => (record.personId === undefined) !== (record.personExternalId === undefined), {
    message: 'Give either personId or personExternalId',
    path: ['personId'],
  })
  .refine(
    (record) =>
      record.endTime === undefined ||
      new Date(record.endTime).getTime() > new Date(record.startTime).getTime(),
    { message: 'endTime must be after startTime', path: ['endTime'] },
  )
  .refine(
    (record) =>
      record.endTime === undefined ||
      Date.parse(record.endTime) - Date.parse(record.startTime) <= MAX_BOOKING_DURATION_MS,
    { message: 'Booking duration must not exceed 7 days', path: ['endTime'] },
  );

/** Runtime contract for a terminal batch submitted as structured records. */
export const TerminalSyncBatchSchema = z.object({
  terminalId: z.string().min(1),
  sourceFile: z.string().optional(),
  records: z.array(TerminalRecordSchema).max(10_000),
});

const MAX_TERMINAL_CSV_BYTES = 2_000_000;

export const TerminalSyncBatchFileSchema = z.object({
  terminalId: z.string().min(1),
  sourceFile: z.string().optional(),
  protocol: z.enum(['HONEYWELL_CSV_V1']).default('HONEYWELL_CSV_V1'),
  csv: z.string().min(1).max(MAX_TERMINAL_CSV_BYTES),
});

export const TerminalHeartbeatSchema = z.object({
  terminalId: z.string().min(1),
  observedAt: z.string().datetime(),
  bufferedRecords: z.number().int().min(0).max(POSTGRES_INT4_MAX).default(0),
  errorCount: z.number().int().min(0).max(POSTGRES_INT4_MAX).default(0),
  details: z
    .union([
      z.record(z.string(), z.unknown()),
      z.array(z.unknown()),
      z.string(),
      z.number(),
      z.boolean(),
      z.null(),
    ])
    .optional()
    .refine(
      (details) =>
        Buffer.byteLength(JSON.stringify(details ?? null), 'utf8') <= MAX_HEARTBEAT_DETAILS_BYTES,
      { message: `details must not exceed ${MAX_HEARTBEAT_DETAILS_BYTES} bytes serialized` },
    ),
});

/** Names a record of the file: the person as received and, once known, the internal id. */
const RecordReferenceSchema = z.object({
  personId: z.string().nullable(),
  personExternalId: z.string().optional(),
  startTime: z.string(),
});

export const TerminalImportResultPayloadSchema = z.object({
  totalRecords: z.number().int().min(0),
  rawRows: z.number().int().min(0).optional(),
  validRows: z.number().int().min(0).optional(),
  malformedRows: z.number().int().min(0).optional(),
  malformedRowDetails: z
    .array(z.object({ line: z.number().int(), field: z.string(), message: z.string() }))
    .optional(),
  created: z.number().int().min(0),
  completed: z.number().int().min(0).default(0),
  duplicates: z.number().int().min(0),
  conflictFlags: z.array(
    RecordReferenceSchema.extend({
      type: z.enum([
        'ABSENCE_CONFLICT',
        'BOOKING_OVERLAP',
        'COVERED_BY_DEPLOYMENT',
        'UNKNOWN_PERSON',
        'IN_THE_FUTURE',
        'NO_ASSIGNMENT',
        'ASSIGNMENT_REQUIRED',
        'TERMS_CHANGE',
        'CLOSING_LOCKED',
      ]),
    }),
  ),
  unknownTimeTypes: z.array(RecordReferenceSchema.extend({ timeTypeCode: z.string() })),
  // These records were imported; HR may want to look at them.
  absenceNotices: z
    .array(RecordReferenceSchema.extend({ absenceType: z.enum(['SICK', 'TRAVEL', 'TRAINING']) }))
    .default([]),
  ingestionChecksum: z.string().length(64),
  sorted: z.literal(true),
});

export type TerminalRecord = z.infer<typeof TerminalRecordSchema>;
export type TerminalSyncBatchInput = z.infer<typeof TerminalSyncBatchSchema>;
export type TerminalSyncBatchFileInput = z.infer<typeof TerminalSyncBatchFileSchema>;
export type TerminalHeartbeatInput = z.infer<typeof TerminalHeartbeatSchema>;
export type TerminalImportResultPayload = z.infer<typeof TerminalImportResultPayloadSchema>;
export type TerminalFileMetrics = Pick<
  TerminalImportResultPayload,
  'rawRows' | 'validRows' | 'malformedRows' | 'malformedRowDetails'
>;
