/** Defines the HR master-data provider contract and its portable record shape. */
import { ServiceUnavailableException } from '@nestjs/common';
import { isDevelopmentOrTest } from '../../platform/runtime-environment.js';

/** A field that is undefined was not delivered and must not overwrite stored data. */
export type HrMasterRecord = {
  externalId: string;
  firstName: string;
  lastName: string;
  email: string;
  role?: string;
  organizationUnit?: string;
  workTimeModel?: string;
  weeklyHours?: string;
  dailyTargetHours?: string;
  /** null means the person has no supervisor. */
  supervisorExternalId?: string | null;
  employmentStartDate?: string;
  employmentEndDate?: string;
  /** First day of a new unit, supervisor, work-time model or hours; required to change them. */
  changeDate?: string;
};

/** Nest injection token for the configured HR master-data source. */
export const HR_MASTER_PROVIDER = Symbol('HR_MASTER_PROVIDER');

/** Boundary for master-data sources consumed by the auditable HR import pipeline. */
export interface HrMasterProviderPort {
  fetchMasterRecords(): Promise<HrMasterRecord[]>;
}

/** Default no-op provider used when no external HR source is configured. */
export class StubHrMasterProvider implements HrMasterProviderPort {
  async fetchMasterRecords(): Promise<HrMasterRecord[]> {
    // An empty list would be recorded as a healthy import of nobody.
    if (!isDevelopmentOrTest()) {
      throw new ServiceUnavailableException(
        'HR provider is not configured. Set HR_PROVIDER_MODE=http and HR_MASTER_API_URL, or send a file.',
      );
    }
    return [];
  }
}
