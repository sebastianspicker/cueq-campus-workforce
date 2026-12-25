/** Application helper for deterministic monthly-closing checklist evaluation. */
import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../../persistence/prisma.service.js';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import type { ChecklistPeriod, ClosingDb } from './closing-checklist-metrics.js';
import {
  emitChecklistViolation,
  evaluateClosingChecklist,
  executeClosingChecklist,
  executeClosingChecklistFindings,
  type ClosingChecklist,
  type ClosingChecklistResponse,
} from './closing-checklist-execution.js';
import { EventOutboxHelper } from '../audit/public.js';
import { PersonHelper } from '../people/public.js';
import { TimeThresholdPolicyHelper } from '../policy/public.js';
import { TIME_ACCOUNTS_PORT, type TimeAccountsPort } from '../attendance/public.js';

@Injectable()
export class ClosingChecklistHelper {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PersonHelper) private readonly personHelper: PersonHelper,
    @Inject(EventOutboxHelper) private readonly eventOutboxHelper: EventOutboxHelper,
    @Inject(TimeThresholdPolicyHelper)
    private readonly timeThresholdPolicyHelper: TimeThresholdPolicyHelper,
    @Inject(TIME_ACCOUNTS_PORT) private readonly timeAccounts: TimeAccountsPort,
  ) {}

  closingChecklist(
    user: AuthenticatedIdentity,
    closingPeriodId: string,
  ): Promise<ClosingChecklistResponse> {
    return executeClosingChecklist(this.dependencies(), user, closingPeriodId);
  }

  closingChecklistFindings(
    user: AuthenticatedIdentity,
    closingPeriodId: string,
    code: string,
    query: unknown,
  ) {
    return executeClosingChecklistFindings(this.dependencies(), user, closingPeriodId, code, query);
  }

  /** The checklist a decision rests on, computed in the deciding transaction. */
  async evaluate(tx: ClosingDb, period: ChecklistPeriod): Promise<ClosingChecklist> {
    return (await evaluateClosingChecklist(this.dependencies(), tx, period)).checklist;
  }

  reportViolations(period: ChecklistPeriod, checklist: ClosingChecklist, db?: ClosingDb) {
    return emitChecklistViolation(this.eventOutboxHelper, period, checklist, db);
  }

  private dependencies() {
    // prettier-ignore
    return { prisma: this.prisma, personHelper: this.personHelper, eventOutboxHelper: this.eventOutboxHelper, timeThresholdPolicyHelper: this.timeThresholdPolicyHelper, timeAccounts: this.timeAccounts };
  }
}
