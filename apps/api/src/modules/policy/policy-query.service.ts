/** Maps the maintained policy catalog to stable API-facing representations. */
import { Injectable } from '@nestjs/common';
import {
  getActivePolicyBundle,
  getPolicyHistory,
  POLICY_HISTORY,
  type PolicyCatalogRule,
  type PolicyRuleType,
} from '@cueq/policy';
import { PolicyBundleQuerySchema, PolicyHistoryQuerySchema } from '@cueq/contracts';
import { parseRequest } from '../../platform/http/validation/zod-validation.pipe.js';

function toPolicyDto(entry: PolicyCatalogRule) {
  const {
    type,
    id,
    name,
    description,
    version,
    effectiveFrom,
    effectiveTo,
    createdAt,
    createdBy,
    ...payload
  } = entry;
  return {
    type,
    id,
    name,
    description,
    version,
    effectiveFrom,
    effectiveTo,
    createdAt,
    createdBy,
    payload,
  };
}

/**
 * Maps the policy catalog into stable API DTOs without exposing internal rule implementation details.
 */
@Injectable()
export class PolicyQueryService {
  async policyBundle(query: unknown) {
    const parsed = parseRequest(PolicyBundleQuerySchema, query);
    const asOf = parsed.asOf ?? new Date().toISOString().slice(0, 10);
    const policies = getActivePolicyBundle(asOf).map(toPolicyDto);

    if (policies.length > 0) return { asOf, policies };
    const first = POLICY_HISTORY.map((rule) => rule.effectiveFrom).sort()[0];
    return { asOf, policies, notice: `There are no rules before ${first}.` };
  }

  async policyHistory(query: unknown) {
    const parsed = parseRequest(PolicyHistoryQuerySchema, query);
    const entries = getPolicyHistory(parsed.type as PolicyRuleType | undefined).map(toPolicyDto);

    return {
      total: entries.length,
      entries,
    };
  }
}
