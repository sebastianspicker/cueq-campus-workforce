/** Selects the HR master-data source from HR_PROVIDER_MODE. */
import { StubHrMasterProvider, type HrMasterProviderPort } from './hr-master-provider.port.js';
import { HttpHrMasterProvider } from './http-hr-master-provider.adapter.js';

/** An unknown mode stops the start; the stub would answer every import with an empty list. */
export function createHrMasterProvider(): HrMasterProviderPort {
  const mode = process.env.HR_PROVIDER_MODE?.trim().toLowerCase() || 'stub';
  if (mode === 'http') return new HttpHrMasterProvider();
  if (mode === 'stub') return new StubHrMasterProvider();
  throw new Error('Unsupported HR_PROVIDER_MODE value. Expected one of: stub, http.');
}
