/** Custom report option, query, and response contracts. */
import { z } from 'zod';
import { DateSchema, IdSchema, validateReportDateRange, validateWholeMonths } from './common.js';
import { ReportSuppressionSchema } from './reporting-family.js';

export const CustomReportTypeSchema = z.enum(['TEAM_ABSENCE', 'OE_OVERTIME', 'CLOSING_COMPLETION']);

export const CustomReportGroupBySchema = z.enum(['ORGANIZATION_UNIT', 'NONE']);

export const CustomReportMetricSchema = z.enum([
  'requests',
  'days',
  'people',
  'totalOvertimeHours',
  'completionRate',
  'exported',
]);

export const CustomReportOptionsSchema = z.object({
  reportTypes: z.array(CustomReportTypeSchema),
  groupBy: z.array(CustomReportGroupBySchema),
  metrics: z.array(CustomReportMetricSchema),
});

function customReportPreviewQuerySchema<T extends z.ZodTypeAny>(metrics: T) {
  return z
    .object({
      reportType: CustomReportTypeSchema,
      groupBy: CustomReportGroupBySchema,
      metrics,
      from: DateSchema,
      to: DateSchema,
      organizationUnitId: IdSchema.optional(),
    })
    .superRefine((input, ctx) => {
      validateReportDateRange(input, ctx);
      if (input.reportType === 'TEAM_ABSENCE') validateWholeMonths(input, ctx);
    });
}

export const CustomReportPreviewQuerySchema = customReportPreviewQuerySchema(
  z.array(CustomReportMetricSchema).min(1).max(4),
);

/** Query-param version with string-to-array coercion for GET requests */
export const CustomReportPreviewQueryParamsSchema = customReportPreviewQuerySchema(
  z.preprocess(
    (val) => (typeof val === 'string' ? [val] : val),
    z.array(CustomReportMetricSchema).min(1).max(4),
  ),
);

export const CustomReportPreviewRowSchema = z.object({
  group: z.string(),
  metrics: z.record(z.string(), z.number()),
});

/** @public The answer of the custom report preview; no client parses it yet. */
export const CustomReportPreviewSchema = z.object({
  reportType: CustomReportTypeSchema,
  groupBy: CustomReportGroupBySchema,
  from: DateSchema,
  to: DateSchema,
  suppression: ReportSuppressionSchema.optional(),
  /** Empty when the report is suppressed. */
  rows: z.array(CustomReportPreviewRowSchema),
});
