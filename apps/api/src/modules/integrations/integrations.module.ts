/** Webhook, terminal, and HR-master integration API surface. */
import { WebhookJobWorker } from './webhook-job-worker.service.js';
import { Module, type OnModuleInit } from '@nestjs/common';
import { AuditModule } from '../audit/public.js';
import { PeopleModule } from '../people/public.js';
import { TransactionsModule } from '../../platform/transactions/transactions.module.js';
import { createHrMasterProvider } from './create-hr-master-provider.js';
import { warnAboutMissingIntegrationTokens } from './credentials/integration-token.js';
import { HrImportController } from './hr-import.controller.js';
import { HrImportService } from './hr-import.service.js';
import { HR_MASTER_PROVIDER } from './hr-master-provider.port.js';
import { IntegrationsController } from './integrations.controller.js';
import { TerminalDevicesController } from './terminal-devices.controller.js';
import { TerminalDevicesService } from './terminal-devices.service.js';
import { TerminalGatewayService } from './terminal-gateway.service.js';
import { TerminalIntegrationController } from './terminal-integration.controller.js';
import { TerminalSyncController } from './terminal-sync.controller.js';
import { WebhookDomainService } from './webhook-domain.service.js';

@Module({
  imports: [AuditModule, PeopleModule, TransactionsModule],
  controllers: [
    HrImportController,
    IntegrationsController,
    TerminalDevicesController,
    TerminalIntegrationController,
    TerminalSyncController,
  ],
  providers: [
    TerminalDevicesService,
    TerminalGatewayService,
    HrImportService,
    WebhookDomainService,
    WebhookJobWorker,
    { provide: HR_MASTER_PROVIDER, useFactory: createHrMasterProvider },
  ],
  exports: [TerminalGatewayService, HrImportService, WebhookDomainService],
})
export class IntegrationsModule implements OnModuleInit {
  onModuleInit(): void {
    warnAboutMissingIntegrationTokens();
  }
}
