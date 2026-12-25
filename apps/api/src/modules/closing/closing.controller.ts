/** Exposes monthly closing, correction, and payroll export endpoints. */
import { Body, Controller, Get, Inject, Param, Post, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import { Role } from '@cueq/database';
import {
  ClosingAbsenceCorrectionSchema,
  ClosingBookingCorrectionSchema,
  ClosingExportRequestSchema,
  ClosingPeriodMonthQuerySchema,
  PostCloseCorrectionRequestSchema,
  ClosingBookingCorrectionResponseSchema,
  ClosingChecklistResponseSchema,
  ClosingExportListSchema,
  ClosingExportResponseSchema,
  ClosingPeriodListSchema,
  ClosingPeriodMutationResponseSchema,
  ClosingPeriodReferenceSchema,
  ClosingPeriodSchema,
  ClosingPeopleSchema,
  ClosingPersonRecordsSchema,
  ClosingReasonSchema,
  CreateClosingPeriodSchema,
  WorkflowInstanceSchema,
} from '@cueq/contracts';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import { CurrentUser } from '../../platform/auth/decorators/current-user.decorator.js';
import { Roles } from '../../platform/auth/decorators/roles.decorator.js';
import { ParseCuidPipe } from '../../platform/http/validation/parse-cuid.pipe.js';
import { ZodValidationPipe } from '../../platform/http/validation/zod-validation.pipe.js';
import { ClosingDomainService } from './closing-domain.service.js';
import { ClosingPeriodCreateService } from './closing-period-create.js';
import { ClosingPersonRecordsService } from './closing-person-records.service.js';
import type { Response } from 'express';
import { ApiContract } from '../../platform/http/api-contract.decorator.js';

/** HTTP boundary for monthly closing, including guarded corrections and traceable payroll exports. */
@ApiTags('closing')
@ApiBearerAuth()
@Controller('v1/closing-periods')
export class ClosingController {
  constructor(
    @Inject(ClosingDomainService) private readonly closingService: ClosingDomainService,
    @Inject(ClosingPeriodCreateService) private readonly periodCreate: ClosingPeriodCreateService,
    @Inject(ClosingPersonRecordsService) private readonly records: ClosingPersonRecordsService,
  ) {}

  @ApiContract({ body: CreateClosingPeriodSchema, response: ClosingPeriodMutationResponseSchema })
  @Post()
  @Roles(Role.HR, Role.ADMIN)
  @ApiOperation({ summary: 'Create an open closing period for a month (global or per unit)' })
  create(@CurrentUser() user: AuthenticatedIdentity, @Body() payload: unknown) {
    return this.periodCreate.create(user, payload);
  }

  @ApiContract({ response: ClosingPeriodReferenceSchema })
  @Post(':id/withdraw')
  @Roles(Role.HR, Role.ADMIN)
  @ApiOperation({ summary: 'Withdraw a closing period that was created by mistake' })
  withdraw(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) closingPeriodId: string,
  ) {
    return this.periodCreate.withdraw(user, closingPeriodId);
  }

  @ApiContract({ query: ClosingPeriodMonthQuerySchema, response: ClosingPeriodListSchema })
  @Get()
  @Roles(Role.TEAM_LEAD, Role.HR, Role.ADMIN)
  @ApiOperation({ summary: 'List closing periods' })
  list(
    @CurrentUser() user: AuthenticatedIdentity,
    @Query(new ZodValidationPipe(ClosingPeriodMonthQuerySchema))
    query: { from?: string; to?: string; organizationUnitId?: string },
  ) {
    return this.closingService.listClosingPeriods(
      user,
      query.from,
      query.to,
      query.organizationUnitId,
    );
  }

  // Declared before `:id`, which would otherwise take the path.
  @ApiContract({ query: ClosingPeriodMonthQuerySchema, response: ClosingExportListSchema })
  @Get('exports')
  @Roles(Role.HR, Role.ADMIN, Role.PAYROLL)
  @ApiOperation({ summary: 'List exported periods with their payroll files' })
  exports(@CurrentUser() user: AuthenticatedIdentity, @Query() query: unknown) {
    return this.closingService.listExports(user, query);
  }

  @ApiContract({ response: ClosingPeriodSchema })
  @Get(':id')
  @Roles(Role.TEAM_LEAD, Role.HR, Role.ADMIN)
  @ApiOperation({ summary: 'Get closing period details' })
  detail(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) closingPeriodId: string,
  ) {
    return this.closingService.getClosingPeriod(user, closingPeriodId);
  }

  @ApiContract({ response: ClosingPeriodMutationResponseSchema })
  @Post(':id/start-review')
  @Roles(Role.HR, Role.ADMIN)
  @ApiOperation({
    summary:
      'Start the review of a reopened period (HR/Admin), or of any open one in an emergency (admin-only when enabled)',
  })
  startReview(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) closingPeriodId: string,
  ) {
    return this.closingService.startClosingReview(user, closingPeriodId);
  }

  @ApiContract({ body: ClosingReasonSchema, response: ClosingPeriodMutationResponseSchema })
  @Post(':id/lead-approve')
  @Roles(Role.TEAM_LEAD, Role.HR, Role.ADMIN)
  @ApiOperation({
    summary: 'Record the team-lead sign-off: lead, deputy, or HR instead of them with a reason',
  })
  leadApprove(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) closingPeriodId: string,
    @Body() payload?: unknown,
  ) {
    return this.closingService.leadApproveClosing(user, closingPeriodId, payload);
  }

  @ApiContract({ response: ClosingChecklistResponseSchema })
  @Get(':id/checklist')
  @Roles(Role.TEAM_LEAD, Role.HR, Role.ADMIN)
  @ApiOperation({ summary: 'Generate checklist for closing period' })
  checklist(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) closingPeriodId: string,
  ) {
    return this.closingService.closingChecklist(user, closingPeriodId);
  }

  @Get(':id/checklist/:code/findings')
  @Roles(Role.TEAM_LEAD, Role.HR, Role.ADMIN)
  @ApiOperation({ summary: 'List all findings of one checklist item' })
  checklistFindings(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) closingPeriodId: string,
    @Param('code') code: string,
    @Query() query: unknown,
  ) {
    return this.closingService.closingChecklistFindings(user, closingPeriodId, code, query);
  }

  @ApiContract({ response: ClosingPeriodMutationResponseSchema })
  @Post(':id/approve')
  @Roles(Role.HR, Role.ADMIN)
  @ApiOperation({ summary: 'Approve closing period' })
  approve(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) closingPeriodId: string,
  ) {
    return this.closingService.approveClosing(user, closingPeriodId);
  }

  @Post(':id/prepare-accounts')
  @Roles(Role.HR, Role.ADMIN)
  @ApiOperation({ summary: 'Prepare and recalculate appointment time accounts' })
  prepareAccounts(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) closingPeriodId: string,
  ) {
    return this.closingService.prepareTimeAccounts(user, closingPeriodId);
  }

  @ApiContract({ body: ClosingExportRequestSchema, response: ClosingExportResponseSchema })
  @Post(':id/export')
  @Roles(Role.HR, Role.ADMIN)
  @ApiOperation({ summary: 'Export closing period run with deterministic CSV checksum' })
  exportRun(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) closingPeriodId: string,
    @Body(new ZodValidationPipe(ClosingExportRequestSchema)) payload?: unknown,
  ) {
    return this.closingService.exportClosing(user, closingPeriodId, payload);
  }

  @Get(':closingPeriodId/export-runs/:runId/csv')
  @Roles(Role.HR, Role.ADMIN, Role.PAYROLL)
  @ApiProduces('text/csv')
  @ApiOperation({ summary: 'Download canonical payroll CSV artifact for an export run' })
  async downloadCsv(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('closingPeriodId', ParseCuidPipe) closingPeriodId: string,
    @Param('runId', ParseCuidPipe) runId: string,
    @Res() response: Response,
  ) {
    const result = await this.closingService.getExportRunCsv(user, closingPeriodId, runId);
    response.setHeader('Content-Type', result.contentType);
    response.setHeader('Content-Disposition', `attachment; filename=\"${result.filename}\"`);
    response.setHeader('X-Checksum-Sha256', result.checksum);
    response.status(200).send(result.csv);
  }

  @Get(':closingPeriodId/export-runs/:runId/artifact')
  @Roles(Role.HR, Role.ADMIN, Role.PAYROLL)
  @ApiOperation({ summary: 'Download canonical payroll export artifact for an export run' })
  async downloadArtifact(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('closingPeriodId', ParseCuidPipe) closingPeriodId: string,
    @Param('runId', ParseCuidPipe) runId: string,
    @Res() response: Response,
  ) {
    const result = await this.closingService.getExportRunArtifact(user, closingPeriodId, runId);
    response.setHeader('Content-Type', result.contentType);
    response.setHeader('Content-Disposition', `attachment; filename=\"${result.filename}\"`);
    response.setHeader('X-Checksum-Sha256', result.checksum);
    response.status(200).send(result.artifact);
  }

  @ApiContract({ body: PostCloseCorrectionRequestSchema, response: WorkflowInstanceSchema })
  @Post(':id/post-close-corrections')
  @Roles(Role.HR, Role.ADMIN)
  @ApiOperation({ summary: 'Create post-close correction workflow' })
  postCloseCorrection(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) closingPeriodId: string,
    @Body(new ZodValidationPipe(PostCloseCorrectionRequestSchema))
    payload: { reason?: string },
  ): Promise<unknown> {
    return this.closingService.postCloseCorrection(user, closingPeriodId, payload?.reason);
  }

  @ApiContract({ response: ClosingPeopleSchema })
  @Get(':id/people')
  @Roles(Role.HR, Role.ADMIN)
  @ApiOperation({ summary: 'List everybody the closing covers, by name' })
  people(@Param('id', ParseCuidPipe) closingPeriodId: string) {
    return this.records.people(closingPeriodId);
  }

  @ApiContract({ response: ClosingPersonRecordsSchema })
  @Get(':id/people/:personId/records')
  @Roles(Role.HR, Role.ADMIN)
  @ApiOperation({ summary: "List one person's bookings and absences in the closing month" })
  personRecords(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) closingPeriodId: string,
    @Param('personId', ParseCuidPipe) personId: string,
  ) {
    return this.records.list(user, closingPeriodId, personId);
  }

  @ApiContract({
    body: ClosingBookingCorrectionSchema,
    response: ClosingBookingCorrectionResponseSchema,
  })
  @Post(':id/corrections/bookings')
  @Roles(Role.HR, Role.ADMIN)
  @ApiOperation({ summary: 'Apply approved post-close booking correction (HR/Admin only)' })
  applyBookingCorrection(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) closingPeriodId: string,
    @Body(new ZodValidationPipe(ClosingBookingCorrectionSchema)) payload: unknown,
  ) {
    return this.closingService.applyPostCloseBookingCorrection(user, closingPeriodId, payload);
  }

  @ApiContract({ body: ClosingAbsenceCorrectionSchema })
  @Post(':id/corrections/absences')
  @Roles(Role.HR, Role.ADMIN)
  @ApiOperation({ summary: 'Apply approved post-close absence correction (HR/Admin only)' })
  applyAbsenceCorrection(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) closingPeriodId: string,
    @Body(new ZodValidationPipe(ClosingAbsenceCorrectionSchema)) payload: unknown,
  ) {
    return this.closingService.applyPostCloseAbsenceCorrection(user, closingPeriodId, payload);
  }

  @ApiContract({ body: ClosingReasonSchema, response: ClosingPeriodMutationResponseSchema })
  @Post(':id/reopen')
  @Roles(Role.HR, Role.ADMIN)
  @ApiOperation({ summary: 'Re-open a closing period that has not been exported (HR/Admin)' })
  reopen(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) closingPeriodId: string,
    @Body() payload?: unknown,
  ) {
    return this.closingService.reopenClosing(user, closingPeriodId, payload);
  }
}
