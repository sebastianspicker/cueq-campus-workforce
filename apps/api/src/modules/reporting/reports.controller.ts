/** Exposes role-gated reports with report-specific scope and privacy handling. */
import { Controller, Get, Inject, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Role } from '@cueq/database';
import {
  TeamAbsenceQuerySchema,
  OeOvertimeQuerySchema,
  ClosingCompletionQuerySchema,
  AuditSummaryQuerySchema,
  ComplianceSummaryQuerySchema,
  CustomReportPreviewQueryParamsSchema,
  CustomReportOptionsSchema,
  CustomReportPreviewSchema,
} from '@cueq/contracts';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import { CurrentUser } from '../../platform/auth/decorators/current-user.decorator.js';
import { Roles } from '../../platform/auth/decorators/roles.decorator.js';
import { ZodValidationPipe } from '../../platform/http/validation/zod-validation.pipe.js';
import { ReportingService } from './reporting.service.js';
import {
  AuditSummaryReportDto,
  ClosingCompletionReportDto,
  ComplianceSummaryReportDto,
  OeOvertimeReportDto,
  TeamAbsenceReportDto,
} from './reporting.dto.js';
import { ApiContract } from '../../platform/http/api-contract.decorator.js';

/** Reporting boundary whose services apply each report's scope and suppression rules. */
@ApiTags('reports')
@ApiBearerAuth()
@Controller('v1/reports')
export class ReportsController {
  constructor(@Inject(ReportingService) private readonly reportingService: ReportingService) {}

  @ApiContract({ query: TeamAbsenceQuerySchema })
  @Get('team-absence')
  @Roles(Role.TEAM_LEAD, Role.HR, Role.ADMIN, Role.DATA_PROTECTION, Role.WORKS_COUNCIL)
  @ApiOperation({ summary: 'Team absence report with privacy suppression guardrails' })
  @ApiOkResponse({ type: TeamAbsenceReportDto })
  teamAbsence(
    @CurrentUser() user: AuthenticatedIdentity,
    @Query(new ZodValidationPipe(TeamAbsenceQuerySchema)) query: unknown,
  ) {
    return this.reportingService.reportTeamAbsence(user, query);
  }

  @ApiContract({ query: OeOvertimeQuerySchema })
  @Get('oe-overtime')
  @Roles(Role.HR, Role.ADMIN)
  @ApiOperation({
    summary: 'Organization-unit overtime report with privacy suppression guardrails',
  })
  @ApiOkResponse({ type: OeOvertimeReportDto })
  oeOvertime(
    @CurrentUser() user: AuthenticatedIdentity,
    @Query(new ZodValidationPipe(OeOvertimeQuerySchema)) query: unknown,
  ) {
    return this.reportingService.reportOeOvertime(user, query);
  }

  @ApiContract({ query: ClosingCompletionQuerySchema })
  @Get('closing-completion')
  @Roles(Role.TEAM_LEAD, Role.HR, Role.ADMIN, Role.DATA_PROTECTION, Role.WORKS_COUNCIL)
  @ApiOperation({ summary: 'Closing completion report by status' })
  @ApiOkResponse({ type: ClosingCompletionReportDto })
  closingCompletion(
    @CurrentUser() user: AuthenticatedIdentity,
    @Query(new ZodValidationPipe(ClosingCompletionQuerySchema)) query: unknown,
  ) {
    return this.reportingService.reportClosingCompletion(user, query);
  }

  @ApiContract({ query: AuditSummaryQuerySchema })
  @Get('audit-summary')
  @Roles(Role.HR, Role.ADMIN, Role.DATA_PROTECTION, Role.WORKS_COUNCIL)
  @ApiOperation({ summary: 'Aggregate audit activity summary for reporting period' })
  @ApiOkResponse({ type: AuditSummaryReportDto })
  auditSummary(
    @CurrentUser() user: AuthenticatedIdentity,
    @Query(new ZodValidationPipe(AuditSummaryQuerySchema)) query: unknown,
  ) {
    return this.reportingService.reportAuditSummary(user, query);
  }

  @ApiContract({ query: ComplianceSummaryQuerySchema })
  @Get('compliance-summary')
  @Roles(Role.HR, Role.ADMIN, Role.DATA_PROTECTION, Role.WORKS_COUNCIL)
  @ApiOperation({ summary: 'Aggregate compliance and privacy summary for reporting period' })
  @ApiOkResponse({ type: ComplianceSummaryReportDto })
  complianceSummary(
    @CurrentUser() user: AuthenticatedIdentity,
    @Query(new ZodValidationPipe(ComplianceSummaryQuerySchema)) query: unknown,
  ) {
    return this.reportingService.reportComplianceSummary(user, query);
  }

  @ApiContract({ response: CustomReportOptionsSchema })
  @Get('custom/options')
  @Roles(Role.TEAM_LEAD, Role.HR, Role.ADMIN, Role.DATA_PROTECTION, Role.WORKS_COUNCIL)
  @ApiOperation({ summary: 'List whitelisted custom report builder options' })
  customOptions(@CurrentUser() user: AuthenticatedIdentity) {
    return this.reportingService.reportCustomOptions(user);
  }

  @ApiContract({ query: CustomReportPreviewQueryParamsSchema, response: CustomReportPreviewSchema })
  @Get('custom/preview')
  @Roles(Role.TEAM_LEAD, Role.HR, Role.ADMIN, Role.DATA_PROTECTION, Role.WORKS_COUNCIL)
  @ApiOperation({ summary: 'Preview custom report builder output (aggregate only)' })
  customPreview(
    @CurrentUser() user: AuthenticatedIdentity,
    @Query(new ZodValidationPipe(CustomReportPreviewQueryParamsSchema)) query: unknown,
  ) {
    return this.reportingService.reportCustomPreview(user, query);
  }
}
