import { ApiContractError, ApiNetworkError, ApiRequestError } from './api-client-errors';
import type { ApiRequest, ApiResponseSchema } from './api-client-types';
import type { ApiErrorTexts } from './api-error-message';
import { createApiFetch } from './api-fetch';
import {
  normalizeApiContractIssues,
  readApiResponsePayload,
  safeApiErrorPayload,
} from './api-response';

/** Creates a schema-validating request function; authorization and data visibility remain server concerns. */
export function createApiRequest(baseUrl: string, token: string, texts: ApiErrorTexts): ApiRequest {
  const apiFetch = createApiFetch(baseUrl, token);

  return async function apiRequest<T>(
    path: string,
    schema: ApiResponseSchema<T>,
    init?: RequestInit,
  ): Promise<T> {
    const response = await apiFetch(path, init).catch((cause: unknown) => {
      // An aborted request is not a failure; callers recognise it by its name.
      if (cause instanceof DOMException && cause.name === 'AbortError') throw cause;
      throw new ApiNetworkError(texts.network);
    });
    const payload = await readApiResponsePayload(
      response,
      () => new ApiContractError(texts.contract),
    );

    if (!response.ok) {
      const safePayload = safeApiErrorPayload(payload);
      throw new ApiRequestError(
        response.status,
        texts.response(response.status, safePayload),
        safePayload,
      );
    }

    try {
      return schema.parse(payload);
    } catch (error) {
      throw new ApiContractError(texts.contract, normalizeApiContractIssues(error));
    }
  };
}
