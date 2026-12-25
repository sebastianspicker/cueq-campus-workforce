/** Fetches and validates HR master data from the configured HTTP provider. */
import { BadGatewayException, ServiceUnavailableException } from '@nestjs/common';
import { z } from 'zod';
import { isDevelopmentOrTest } from '../../platform/runtime-environment.js';
import type { HrMasterProviderPort, HrMasterRecord } from './hr-master-provider.port.js';
import { MAX_HR_IMPORT_RECORDS } from './hr-import-validation.js';

const MAX_HR_PROVIDER_RESPONSE_BYTES = 2_000_000;
const boundedText = z.string().max(320).trim().min(1);
const hours = z.string().max(50).trim().min(1);
const date = z.string().date();

/** Anything an HR system may not know can be left out; null means "none". */
const HrMasterApiRecordSchema = z.object({
  externalId: boundedText,
  firstName: boundedText,
  lastName: boundedText,
  email: z.string().max(320).trim().email(),
  role: boundedText.optional(),
  organizationUnit: boundedText.optional(),
  workTimeModel: boundedText.optional(),
  weeklyHours: hours.optional(),
  dailyTargetHours: hours.optional(),
  supervisorExternalId: boundedText.nullish(),
  employmentStartDate: date.nullish(),
  employmentEndDate: date.nullish(),
  changeDate: date.nullish(),
});

const HrMasterApiResponseSchema = z.union([
  z.array(HrMasterApiRecordSchema).max(MAX_HR_IMPORT_RECORDS),
  z.object({
    records: z.array(HrMasterApiRecordSchema).max(MAX_HR_IMPORT_RECORDS),
  }),
]);

const DEFAULT_TIMEOUT_MS = 10_000;
const MIN_TIMEOUT_MS = 100;
const MAX_TIMEOUT_MS = 60_000;

/** Names where the first fault is, never the value: the payload holds personal data. */
function firstSchemaIssue(json: unknown): string {
  const records = Array.isArray(json) ? json : (json as { records?: unknown } | null)?.records;
  const issue = z.array(HrMasterApiRecordSchema).max(MAX_HR_IMPORT_RECORDS).safeParse(records).error
    ?.issues[0];
  return issue ? ` at records[${issue.path.join('.')}]` : '';
}

async function readBoundedJson(response: Response): Promise<unknown> {
  const declaredLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_HR_PROVIDER_RESPONSE_BYTES) {
    throw new BadGatewayException('HR master API response exceeds the size limit.');
  }
  if (!response.body) {
    throw new BadGatewayException('HR master API returned an empty response body.');
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    totalBytes += value.byteLength;
    if (totalBytes > MAX_HR_PROVIDER_RESPONSE_BYTES) {
      await reader.cancel();
      throw new BadGatewayException('HR master API response exceeds the size limit.');
    }
    chunks.push(value);
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    // Replacing invalid bytes would store damaged names without a word.
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown;
  } catch {
    throw new BadGatewayException('HR master API returned invalid JSON or invalid UTF-8.');
  }
}

function configuredUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new ServiceUnavailableException('HR_MASTER_API_URL is invalid.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ServiceUnavailableException('HR_MASTER_API_URL must use HTTP or HTTPS.');
  }
  if (parsed.username || parsed.password) {
    throw new ServiceUnavailableException('HR_MASTER_API_URL must not include credentials.');
  }
  if (!isDevelopmentOrTest() && parsed.protocol !== 'https:') {
    throw new ServiceUnavailableException(
      'HR_MASTER_API_URL must use HTTPS outside development and test.',
    );
  }

  return parsed;
}

function configuredTimeoutMs(rawTimeout: string | undefined): number {
  const parsed = Number(rawTimeout ?? DEFAULT_TIMEOUT_MS);
  if (!Number.isFinite(parsed)) {
    return DEFAULT_TIMEOUT_MS;
  }

  return Math.min(Math.max(Math.trunc(parsed), MIN_TIMEOUT_MS), MAX_TIMEOUT_MS);
}

/**
 * HTTP adapter for the optional HR master-data source.
 * It validates configuration and response shape before data enters the import pipeline.
 */
export class HttpHrMasterProvider implements HrMasterProviderPort {
  async fetchMasterRecords(): Promise<HrMasterRecord[]> {
    const url = process.env.HR_MASTER_API_URL;
    if (!url) {
      throw new ServiceUnavailableException('HR_MASTER_API_URL is not configured.');
    }

    const target = configuredUrl(url);
    const timeoutMs = configuredTimeoutMs(process.env.HR_MASTER_API_TIMEOUT_MS);
    const token = process.env.HR_MASTER_API_TOKEN;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(target, {
        method: 'GET',
        redirect: 'error',
        headers: {
          Accept: 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new BadGatewayException(`HR master API returned ${response.status}.`);
      }

      const json = await readBoundedJson(response);
      const parsed = HrMasterApiResponseSchema.safeParse(json);
      if (!parsed.success) {
        throw new BadGatewayException(
          `HR master API returned an invalid payload schema${firstSchemaIssue(json)}.`,
        );
      }

      const records = Array.isArray(parsed.data) ? parsed.data : parsed.data.records;
      return records.map((record) => ({
        ...record,
        employmentStartDate: record.employmentStartDate ?? undefined,
        employmentEndDate: record.employmentEndDate ?? undefined,
        changeDate: record.changeDate ?? undefined,
      }));
    } catch (error) {
      if (error instanceof BadGatewayException || error instanceof ServiceUnavailableException) {
        throw error;
      }

      throw new BadGatewayException('Failed to fetch HR master records.');
    } finally {
      clearTimeout(timer);
    }
  }
}
