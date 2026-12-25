/** Exposes integration-authenticated HR import-run endpoints. */
import {
  Body,
  Controller,
  Get,
  Headers,
  Inject,
  Param,
  Post,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiOperation,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';
import { Public } from '../../platform/auth/decorators/public.decorator.js';
import { ParseCuidPipe } from '../../platform/http/validation/parse-cuid.pipe.js';
import { HrImportService } from './hr-import.service.js';
import { ApiContract } from '../../platform/http/api-contract.decorator.js';
import { HrImportPayloadSchema } from './hr-import-runner.js';

function isFailedHrImportRun(result: unknown): result is { status: 'FAILED' } {
  return (
    typeof result === 'object' &&
    result !== null &&
    'status' in result &&
    result.status === 'FAILED'
  );
}

/** Integration-authenticated boundary for auditable HR master-data import runs. */
@ApiTags('hr-import')
@ApiSecurity('integration-token')
@Controller('v1/hr/import-runs')
export class HrImportController {
  constructor(@Inject(HrImportService) private readonly hrImportService: HrImportService) {}

  @ApiContract({ body: HrImportPayloadSchema })
  @Post()
  @Public()
  @ApiOperation({ summary: 'Run HR master data import (file/API, integration token required)' })
  @ApiCreatedResponse({
    description:
      'Run recorded as SUCCEEDED, or PARTIAL when some rows were refused; see summary.issues',
  })
  @ApiBadRequestResponse({
    description: 'Unreadable or empty CSV, or no valid row; no run created',
  })
  @ApiConflictResponse({
    description:
      'Retry with the same payload. HR_IMPORT_IN_PROGRESS: another import holds the lock and no run is recorded. Any other code: a concurrent write stopped this run, which is recorded as FAILED',
    schema: {
      example: {
        statusCode: 409,
        code: 'HR_IMPORT_IN_PROGRESS',
        message: 'Another HR import is already in progress.',
        retryable: true,
      },
    },
  })
  runImport(
    @Headers('x-integration-token') integrationToken: string | string[] | undefined,
    @Body() payload: unknown,
  ): Promise<unknown> {
    return this.hrImportService.runImport(integrationToken, payload).then((result) => {
      if (isFailedHrImportRun(result)) {
        throw new UnprocessableEntityException({
          message: 'HR import failed.',
          ...result,
        });
      }

      return result;
    });
  }

  @Get(':id')
  @Public()
  @ApiOperation({ summary: 'Get HR import run by id (integration token required)' })
  getImportRun(
    @Headers('x-integration-token') integrationToken: string | string[] | undefined,
    @Param('id', ParseCuidPipe) runId: string,
  ): Promise<unknown> {
    return this.hrImportService.getRun(integrationToken, runId);
  }
}
