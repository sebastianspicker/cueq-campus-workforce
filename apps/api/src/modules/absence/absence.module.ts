/** Leave requests, adjustments, balances, and absence-calendar API surface. */
import { Global, Module } from '@nestjs/common';
import { ABSENCE_WORKFLOW_EFFECTS_PORT } from '../../application/ports/workflow-side-effects.port.js';
import { ABSENCE_DAYS_PORT } from '../../application/ports/absence-days.port.js';
import { ABSENCE_CORRECTION_PORT } from '../../application/ports/absence-correction.port.js';
import { AuditModule } from '../audit/public.js';
import { PeopleModule } from '../people/public.js';
import { TransactionsModule } from '../../platform/transactions/transactions.module.js';
import { WorkflowRuntimeModule } from '../workflows/workflow-runtime.public.js';
import { AbsenceChangeService } from './absence-change.service.js';
import { AbsenceDaysService } from './absence-days.service.js';
import { AbsenceDomainService } from './absence-domain.service.js';
import { AbsencesController } from './absences.controller.js';
import { CalendarController } from './calendar.controller.js';
import { LeaveAdjustmentsController } from './leave-adjustments.controller.js';
import { LeaveBalanceController } from './leave-balance.controller.js';
import { LeaveBalanceHelper } from './leave-balance.helper.js';
import { WorkflowAbsenceEffectsService } from './workflow-absence-effects.service.js';

// Global, because the people feature recounts leave days and is itself imported here.
@Global()
@Module({
  imports: [AuditModule, PeopleModule, TransactionsModule, WorkflowRuntimeModule],
  controllers: [
    AbsencesController,
    CalendarController,
    LeaveAdjustmentsController,
    LeaveBalanceController,
  ],
  providers: [
    AbsenceChangeService,
    AbsenceDaysService,
    AbsenceDomainService,
    LeaveBalanceHelper,
    WorkflowAbsenceEffectsService,
    { provide: ABSENCE_WORKFLOW_EFFECTS_PORT, useExisting: WorkflowAbsenceEffectsService },
    { provide: ABSENCE_DAYS_PORT, useExisting: AbsenceDaysService },
    { provide: ABSENCE_CORRECTION_PORT, useExisting: AbsenceChangeService },
  ],
  exports: [
    AbsenceDomainService,
    ABSENCE_DAYS_PORT,
    ABSENCE_CORRECTION_PORT,
    ABSENCE_WORKFLOW_EFFECTS_PORT,
  ],
})
export class AbsenceModule {}
