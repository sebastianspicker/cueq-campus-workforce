/** Exposes the integration-token-protected endpoints of the terminal gateway. */
import { Body, Controller, Get, Headers, Inject, Post } from '@nestjs/common';
import { ApiOperation, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { Public } from '../../platform/auth/decorators/public.decorator.js';
import { TerminalGatewayService } from './terminal-gateway.service.js';
import { ApiContract } from '../../platform/http/api-contract.decorator.js';
import {
  TerminalHeartbeatSchema,
  TerminalSyncBatchFileSchema,
  TerminalSyncBatchSchema,
} from './terminal-contracts.js';

/** Integration-token boundary for heartbeats, terminal health and batches sent without a person. */
@ApiTags('terminal-sync')
@ApiSecurity('integration-token')
@Controller('v1/terminal')
export class TerminalIntegrationController {
  constructor(
    @Inject(TerminalGatewayService) private readonly terminalGatewayService: TerminalGatewayService,
  ) {}

  @ApiContract({ body: TerminalHeartbeatSchema })
  @Post('heartbeats')
  @Public()
  @ApiOperation({ summary: 'Record terminal heartbeat (integration token required)' })
  recordHeartbeat(
    @Headers('x-integration-token') integrationToken: string | string[] | undefined,
    @Body() payload: unknown,
  ) {
    return this.terminalGatewayService.recordHeartbeat(integrationToken, payload);
  }

  @ApiContract({ body: TerminalSyncBatchSchema })
  @Post('batches')
  @Public()
  @ApiOperation({ summary: 'Import a terminal batch (integration token required)' })
  receiveBatch(
    @Headers('x-integration-token') integrationToken: string | string[] | undefined,
    @Body() payload: unknown,
  ) {
    return this.terminalGatewayService.receiveBatch(integrationToken, payload);
  }

  @ApiContract({ body: TerminalSyncBatchFileSchema })
  @Post('batches/file')
  @Public()
  @ApiOperation({ summary: 'Import a terminal CSV file (integration token required)' })
  receiveBatchFile(
    @Headers('x-integration-token') integrationToken: string | string[] | undefined,
    @Body() payload: unknown,
  ) {
    return this.terminalGatewayService.receiveBatchFile(integrationToken, payload);
  }

  @Get('health')
  @Public()
  @ApiOperation({ summary: 'Read terminal health snapshot (integration token required)' })
  health(@Headers('x-integration-token') integrationToken: string | string[] | undefined) {
    return this.terminalGatewayService.health(integrationToken);
  }
}
