/** Exposes authenticated absence request and approval endpoints. */
import { Body, Controller, Get, Inject, Param, Post, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Role } from '@cueq/database';
import {
  CreateAbsenceSchema,
  RemoveAbsenceDaysSchema,
  AbsencePageSchema,
  AbsenceQuerySchema,
  PersonAbsenceQuerySchema,
  PlanningConflictsQuerySchema,
  PlanningConflictsSchema,
} from '@cueq/contracts';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import { Authenticated } from '../../platform/auth/decorators/authenticated.decorator.js';
import { CurrentUser } from '../../platform/auth/decorators/current-user.decorator.js';
import { ParseCuidPipe } from '../../platform/http/validation/parse-cuid.pipe.js';
import { ZodValidationPipe } from '../../platform/http/validation/zod-validation.pipe.js';
import { AbsenceDomainService } from './absence-domain.service.js';
import { AbsenceChangeService } from './absence-change.service.js';
import { AbsenceDto } from './absence.dto.js';
import { ApiContract } from '../../platform/http/api-contract.decorator.js';
import { Roles } from '../../platform/auth/decorators/roles.decorator.js';

/** HTTP boundary for absence requests; domain services enforce actor scope and approval rules. */
@ApiTags('absences')
@ApiBearerAuth()
@Controller('v1/absences')
export class AbsencesController {
  constructor(
    @Inject(AbsenceDomainService) private readonly absenceService: AbsenceDomainService,
    @Inject(AbsenceChangeService) private readonly changeService: AbsenceChangeService,
  ) {}

  @ApiContract({ body: CreateAbsenceSchema })
  @Post()
  @Authenticated()
  @ApiOperation({ summary: 'Create absence request' })
  @ApiCreatedResponse({ type: AbsenceDto })
  create(
    @CurrentUser() user: AuthenticatedIdentity,
    @Body(new ZodValidationPipe(CreateAbsenceSchema)) payload: unknown,
  ): Promise<unknown> {
    return this.absenceService.createAbsence(user, payload);
  }

  @ApiContract({ query: PersonAbsenceQuerySchema, response: AbsencePageSchema })
  @Get()
  @Roles(Role.HR, Role.ADMIN)
  @ApiOperation({ summary: "List another person's absences" })
  listOfPerson(
    @CurrentUser() user: AuthenticatedIdentity,
    @Query() query: unknown,
  ): Promise<unknown> {
    return this.absenceService.listOfPerson(user, query);
  }

  @ApiContract({ query: AbsenceQuerySchema, response: AbsencePageSchema })
  @Get('me')
  @Authenticated()
  @ApiOperation({ summary: 'List authenticated user absences' })
  listMine(@CurrentUser() user: AuthenticatedIdentity, @Query() query: unknown): Promise<unknown> {
    return this.absenceService.listMyAbsences(user, query);
  }

  @Get(':id')
  @Authenticated()
  @ApiOperation({ summary: 'Get an absence by ID' })
  @ApiOkResponse({ type: AbsenceDto })
  getById(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) absenceId: string,
  ): Promise<unknown> {
    return this.absenceService.getAbsenceById(user, absenceId);
  }

  @ApiContract({ query: PlanningConflictsQuerySchema, response: PlanningConflictsSchema })
  @Get(':id/planning-conflicts')
  @Authenticated()
  @ApiOperation({ summary: 'List shifts and on-call duty planned during an absence' })
  planningConflicts(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) absenceId: string,
    @Query() query: unknown,
  ): Promise<unknown> {
    return this.absenceService.planningConflicts(user, absenceId, query);
  }

  @Post(':id/cancel')
  @Authenticated()
  @ApiOperation({ summary: 'Cancel an absence, or ask the approver to cancel it' })
  @ApiCreatedResponse({ type: AbsenceDto })
  cancel(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) absenceId: string,
  ): Promise<unknown> {
    return this.changeService.cancel(user, absenceId);
  }

  @ApiContract({ body: RemoveAbsenceDaysSchema })
  @Post(':id/remove-days')
  @Authenticated()
  @ApiOperation({ summary: 'End an absence early or take days out of it' })
  @ApiCreatedResponse({ type: AbsenceDto })
  removeDays(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) absenceId: string,
    @Body(new ZodValidationPipe(RemoveAbsenceDaysSchema)) payload: unknown,
  ) {
    return this.changeService.removeDays(user, absenceId, payload);
  }
}
