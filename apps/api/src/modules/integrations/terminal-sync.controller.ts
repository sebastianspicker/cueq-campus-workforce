/** Exposes HR/Admin terminal batch import and batch-result lookup endpoints. */
import { Body, Controller, ForbiddenException, Get, Inject, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Role } from '@cueq/database';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import { CurrentUser } from '../../platform/auth/decorators/current-user.decorator.js';
import { Roles } from '../../platform/auth/decorators/roles.decorator.js';
import { ParseCuidPipe } from '../../platform/http/validation/parse-cuid.pipe.js';
import { HR_LIKE_ROLES, PersonHelper } from '../people/public.js';
import { TerminalGatewayService } from './terminal-gateway.service.js';
import { ApiContract } from '../../platform/http/api-contract.decorator.js';
import { TerminalSyncBatchFileSchema } from './terminal-contracts.js';
import { TerminalSyncBatchSchema } from './terminal-contracts.js';

/** HR/Admin boundary for importing offline terminal batches and reading their results. */
@ApiTags('terminal-sync')
@ApiBearerAuth()
@Roles(Role.HR, Role.ADMIN)
@Controller('v1/terminal/sync/batches')
export class TerminalSyncController {
  constructor(
    @Inject(PersonHelper) private readonly personHelper: PersonHelper,
    @Inject(TerminalGatewayService) private readonly terminalGatewayService: TerminalGatewayService,
  ) {}

  @ApiContract({ body: TerminalSyncBatchSchema })
  @Post()
  @ApiOperation({ summary: 'Import terminal offline-sync batch (CSV adapter v0)' })
  async importBatch(@CurrentUser() user: AuthenticatedIdentity, @Body() payload: unknown) {
    return this.terminalGatewayService.importBatch(await this.requireHrActor(user), payload);
  }

  @ApiContract({ body: TerminalSyncBatchFileSchema })
  @Post('file')
  @ApiOperation({ summary: 'Import terminal offline-sync file batch (HONEYWELL_CSV_V1)' })
  async importBatchFile(@CurrentUser() user: AuthenticatedIdentity, @Body() payload: unknown) {
    return this.terminalGatewayService.importBatchFile(await this.requireHrActor(user), payload);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get imported terminal batch by id' })
  getBatch(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) batchId: string,
  ): Promise<unknown> {
    if (!HR_LIKE_ROLES.has(user.role)) {
      throw new ForbiddenException('Only HR/Admin can read terminal batches.');
    }
    return this.terminalGatewayService.getBatch(batchId);
  }

  private async requireHrActor(user: AuthenticatedIdentity) {
    if (!HR_LIKE_ROLES.has(user.role)) {
      throw new ForbiddenException('Only HR/Admin can import terminal batches.');
    }
    const actor = await this.personHelper.personForUser(user);
    return { id: actor.id, role: user.role };
  }
}
