/** Evaluates authorized working-time rules and records resulting evidence. */
import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { evaluateTimeRules as evaluateTimeRulesCore } from '@cueq/domain';
import { getWorkingTimeRules } from '@cueq/policy';
import { TimeRuleEvaluationRequestSchema } from '@cueq/contracts';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import { parseRequest } from '../../platform/http/validation/zod-validation.pipe.js';
import { AuditHelper } from '../audit/public.js';
import { PersonHelper, TIME_ENGINE_ALLOWED_ROLES } from '../people/public.js';
import { TimeThresholdPolicyHelper, withThresholds } from '../policy/public.js';
import { berlinDate } from './berlin-day.js';

/**
 * Evaluates time-engine rules for authorized people and records any persisted evaluation evidence.
 */
@Injectable()
export class TimeEngineDomainService {
  constructor(
    @Inject(AuditHelper) private readonly auditHelper: AuditHelper,
    @Inject(PersonHelper) private readonly personHelper: PersonHelper,
    @Inject(TimeThresholdPolicyHelper)
    private readonly thresholds: Pick<TimeThresholdPolicyHelper, 'getThresholdsAt'>,
  ) {}

  async timeEngineEvaluate(user: AuthenticatedIdentity, payload: unknown) {
    if (!TIME_ENGINE_ALLOWED_ROLES.has(user.role)) {
      throw new ForbiddenException('Role does not permit time-engine rule evaluation.');
    }

    const actor = await this.personHelper.personForUser(user);
    const parsed = parseRequest(TimeRuleEvaluationRequestSchema, payload);
    const firstStart = new Date(
      Math.min(...parsed.intervals.map((interval) => Date.parse(interval.start))),
    );
    // The same limits as in closing and roster planning.
    const rules = withThresholds(
      getWorkingTimeRules(berlinDate(firstStart)),
      await this.thresholds.getThresholdsAt(firstStart),
    );
    const result = evaluateTimeRulesCore(parsed, rules);

    await this.auditHelper.appendAudit({
      actorId: actor.id,
      action: 'TIME_RULES_EVALUATED',
      entityType: 'TimeRuleEvaluation',
      entityId: `${parsed.week}:${new Date().toISOString()}`,
      after: {
        week: parsed.week,
        timezone: parsed.timezone ?? 'Europe/Berlin',
        intervalCount: parsed.intervals.length,
        violations: result.violations.length,
        warnings: result.warnings.length,
        surchargeLines: result.surchargeMinutes,
      },
    });

    return result;
  }
}
