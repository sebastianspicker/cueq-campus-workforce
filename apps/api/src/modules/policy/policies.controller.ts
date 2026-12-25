/** Exposes the policy catalog that governs operational decisions. */
import { Controller, Get, Inject, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Role } from '@cueq/database';
import {
  PolicyBundleQuerySchema,
  PolicyHistoryQuerySchema,
  PolicyBundleSchema,
  PolicyHistorySchema,
} from '@cueq/contracts';
import { Roles } from '../../platform/auth/decorators/roles.decorator.js';
import { ZodValidationPipe } from '../../platform/http/validation/zod-validation.pipe.js';
import { PolicyQueryService } from './policy-query.service.js';
import { ApiContract } from '../../platform/http/api-contract.decorator.js';

/** Policy catalog read boundary for rules that govern workforce operations. */
@ApiTags('policy')
@ApiBearerAuth()
@Controller('v1/policies')
@Roles(Role.HR, Role.ADMIN)
export class PoliciesController {
  constructor(
    @Inject(PolicyQueryService) private readonly policyQueryService: PolicyQueryService,
  ) {}

  @ApiContract({ query: PolicyBundleQuerySchema, response: PolicyBundleSchema })
  @Get()
  @ApiOperation({ summary: 'Resolve active policy bundle for a given date' })
  bundle(
    @Query(new ZodValidationPipe(PolicyBundleQuerySchema))
    query: Record<string, string | undefined>,
  ) {
    return this.policyQueryService.policyBundle(query);
  }

  @ApiContract({ query: PolicyHistoryQuerySchema, response: PolicyHistorySchema })
  @Get('history')
  @ApiOperation({ summary: 'List policy catalog history entries' })
  history(
    @Query(new ZodValidationPipe(PolicyHistoryQuerySchema))
    query: Record<string, string | undefined>,
  ) {
    return this.policyQueryService.policyHistory(query);
  }
}
