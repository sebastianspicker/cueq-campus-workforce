/** Implements terminal batch ingestion, heartbeat tracking, and health reporting. */
import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../../persistence/prisma.service.js';
import {
  importTerminalBatch,
  type TerminalBatchImporter,
  type TerminalBatchImportDependencies,
} from './terminal-batch-import.helper.js';
import { assertIntegrationToken } from './credentials/integration-token.js';
import { importTerminalBatchFile } from './terminal-file-import.js';
import { getTerminalBatch, getTerminalHealth } from './terminal-health.js';
import { recordTerminalHeartbeat } from './terminal-heartbeat.js';
import { AuditHelper, EventOutboxHelper } from '../audit/public.js';
import { ClosingLockHelper } from '../../platform/transactions/closing-lock.helper.js';
import { AssignmentHelper } from '../people/public.js';

const GATEWAY: TerminalBatchImporter = { id: 'system:terminal-gateway' };

/** Whoever holds the shared token learns what was not imported, but nobody's reason for being away. */
function withoutAbsenceNotices<T extends { absenceNotices: unknown }>({
  absenceNotices: _absenceNotices,
  ...result
}: T) {
  return result;
}

/** Keeps the established Nest provider and public API while delegating focused terminal operations. */
@Injectable()
export class TerminalGatewayService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditHelper) private readonly auditHelper: AuditHelper,
    @Inject(EventOutboxHelper) private readonly eventOutboxHelper: EventOutboxHelper,
    @Inject(ClosingLockHelper) private readonly closingLockHelper: ClosingLockHelper,
    @Inject(AssignmentHelper) private readonly assignmentHelper: AssignmentHelper,
  ) {}

  private dependencies(): TerminalBatchImportDependencies {
    return {
      prisma: this.prisma,
      auditHelper: this.auditHelper,
      eventOutboxHelper: this.eventOutboxHelper,
      closingLockHelper: this.closingLockHelper,
      assignmentHelper: this.assignmentHelper,
    };
  }

  async importBatch(importer: TerminalBatchImporter, payload: unknown) {
    return importTerminalBatch(this.dependencies(), importer, payload);
  }
  async importBatchFile(importer: TerminalBatchImporter, payload: unknown) {
    return importTerminalBatchFile(this.dependencies(), importer, payload);
  }
  async receiveBatch(token: string | string[] | undefined, payload: unknown) {
    assertIntegrationToken(token, 'TERMINAL_GATEWAY_TOKEN', 'dev-terminal-token');
    return withoutAbsenceNotices(await this.importBatch(GATEWAY, payload));
  }
  async receiveBatchFile(token: string | string[] | undefined, payload: unknown) {
    assertIntegrationToken(token, 'TERMINAL_GATEWAY_TOKEN', 'dev-terminal-token');
    return withoutAbsenceNotices(await this.importBatchFile(GATEWAY, payload));
  }
  async getBatch(batchId: string) {
    return getTerminalBatch(this.prisma, batchId);
  }
  async recordHeartbeat(token: string | string[] | undefined, payload: unknown) {
    return recordTerminalHeartbeat(this.prisma, token, payload);
  }
  async health(token: string | string[] | undefined) {
    return getTerminalHealth(this.prisma, token);
  }
}
