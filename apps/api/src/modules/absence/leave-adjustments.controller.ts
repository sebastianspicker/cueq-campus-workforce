/** Exposes HR-controlled, auditable leave-adjustment endpoints. */
import { Body, Controller, Get, Inject, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Role } from '@cueq/database';
import {
  CreateLeaveAdjustmentSchema,
  LeaveAdjustmentQuerySchema,
  LeaveAdjustmentSchema,
} from '@cueq/contracts';
import { z } from 'zod';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import { CurrentUser } from '../../platform/auth/decorators/current-user.decorator.js';
import { Roles } from '../../platform/auth/decorators/roles.decorator.js';
import { ZodValidationPipe } from '../../platform/http/validation/zod-validation.pipe.js';
import { AbsenceDomainService } from './absence-domain.service.js';
import { ApiContract } from '../../platform/http/api-contract.decorator.js';

/** HR-facing boundary for leave adjustments, whose domain writes are audit-backed. */
@ApiTags('absences')
@ApiBearerAuth()
@Roles(Role.HR, Role.ADMIN)
@Controller('v1/leave-adjustments')
export class LeaveAdjustmentsController {
  constructor(
    @Inject(AbsenceDomainService) private readonly absenceService: AbsenceDomainService,
  ) {}

  @ApiContract({ body: CreateLeaveAdjustmentSchema, response: LeaveAdjustmentSchema })
  @Post()
  @ApiOperation({ summary: 'Create HR leave adjustment' })
  create(
    @CurrentUser() user: AuthenticatedIdentity,
    @Body(new ZodValidationPipe(CreateLeaveAdjustmentSchema)) payload: unknown,
  ) {
    return this.absenceService.createLeaveAdjustment(user, payload);
  }

  @ApiContract({ query: LeaveAdjustmentQuerySchema, response: z.array(LeaveAdjustmentSchema) })
  @Get()
  @ApiOperation({ summary: 'List leave adjustments' })
  list(
    @CurrentUser() user: AuthenticatedIdentity,
    @Query(new ZodValidationPipe(LeaveAdjustmentQuerySchema))
    query: { personId?: string; assignmentId?: string; year?: string },
  ) {
    return this.absenceService.listLeaveAdjustments(user, query);
  }
}
