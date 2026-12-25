/** Shared date-range query schemas for operational reporting families. */
import { z } from 'zod';
import { DateSchema, IdSchema, validateReportDateRange, validateWholeMonths } from './common.js';

const OrganizationDateRangeQuerySchema = z
  .object({
    organizationUnitId: IdSchema.optional(),
    from: DateSchema,
    to: DateSchema,
  })
  .superRefine(validateReportDateRange);

export const TeamAbsenceQuerySchema =
  OrganizationDateRangeQuerySchema.superRefine(validateWholeMonths);

export const OeOvertimeQuerySchema = OrganizationDateRangeQuerySchema;

export const ClosingCompletionQuerySchema = OrganizationDateRangeQuerySchema;
