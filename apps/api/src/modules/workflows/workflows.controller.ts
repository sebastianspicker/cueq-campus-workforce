/** Exposes workflow inbox, decision, delegation, and policy endpoints. */
import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { Role } from '@cueq/database';
import {
  BookingCorrectionSchema,
  MissingBookingSchema,
  ShiftSwapRequestSchema,
  ShiftSwapConsentSchema,
  OvertimeApprovalRequestSchema,
  WorkflowInboxQuerySchema,
  WorkflowPolicyUpsertSchema,
  WorkflowTypeSchema,
  WorkflowDecisionBodySchema,
  WorkflowDelegationQuerySchema,
  CreateWorkflowDelegationRuleSchema,
  UpdateWorkflowDelegationRuleSchema,
  BookingRequestResponseSchema,
  ShiftSwapConsentListSchema,
  WorkflowDelegationCandidateListSchema,
  WorkflowDelegationCandidateQuerySchema,
  WorkflowDelegationRuleSchema,
  WorkflowInboxItemPageSchema,
  WorkflowInboxItemSchema,
  WorkflowInstanceSchema,
  WorkflowPolicyHistorySchema,
  WorkflowPolicyListSchema,
  WorkflowPolicySchema,
} from '@cueq/contracts';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import { Authenticated } from '../../platform/auth/decorators/authenticated.decorator.js';
import { CurrentUser } from '../../platform/auth/decorators/current-user.decorator.js';
import { Roles } from '../../platform/auth/decorators/roles.decorator.js';
import { ParseCuidPipe } from '../../platform/http/validation/parse-cuid.pipe.js';
import { ZodValidationPipe } from '../../platform/http/validation/zod-validation.pipe.js';
import { WorkflowSwapConsentService } from './workflow-swap-consent.service.js';
import { WorkflowsDomainService } from './workflows-domain.service.js';
import { ApiContract } from '../../platform/http/api-contract.decorator.js';
import { z } from 'zod';

/** Workflow inbox and decision boundary; runtime services serialize the resulting state transitions. */
@ApiTags('workflows')
@ApiBearerAuth()
@Controller('v1/workflows')
export class WorkflowsController {
  constructor(
    @Inject(WorkflowsDomainService)
    private readonly workflowsDomainService: WorkflowsDomainService,
    @Inject(WorkflowSwapConsentService)
    private readonly swapConsents: WorkflowSwapConsentService,
  ) {}

  @ApiContract({ body: BookingCorrectionSchema, response: BookingRequestResponseSchema })
  @Post('booking-corrections')
  @Authenticated()
  @ApiOperation({ summary: 'Create booking correction workflow request' })
  createCorrection(
    @CurrentUser() user: AuthenticatedIdentity,
    @Body(new ZodValidationPipe(BookingCorrectionSchema)) payload: unknown,
  ): Promise<unknown> {
    return this.workflowsDomainService.createBookingCorrection(user, payload);
  }

  @ApiContract({ body: MissingBookingSchema, response: BookingRequestResponseSchema })
  @Post('missing-bookings')
  @Authenticated()
  @ApiOperation({ summary: 'Ask for a booking that was forgotten' })
  createMissingBooking(
    @CurrentUser() user: AuthenticatedIdentity,
    @Body(new ZodValidationPipe(MissingBookingSchema)) payload: unknown,
  ): Promise<unknown> {
    return this.workflowsDomainService.createMissingBooking(user, payload);
  }

  @ApiContract({ body: ShiftSwapRequestSchema, response: WorkflowInstanceSchema })
  @Post('shift-swaps')
  @Authenticated()
  @ApiOperation({ summary: 'Create shift swap workflow request' })
  createShiftSwap(
    @CurrentUser() user: AuthenticatedIdentity,
    @Body(new ZodValidationPipe(ShiftSwapRequestSchema)) payload: unknown,
  ): Promise<unknown> {
    return this.workflowsDomainService.createShiftSwapWorkflow(user, payload);
  }

  @ApiContract({ response: ShiftSwapConsentListSchema })
  @Get('shift-swaps/consents')
  @Authenticated()
  @ApiOperation({ summary: 'List shift swaps waiting for the caller to accept or decline' })
  swapConsentRequests(@CurrentUser() user: AuthenticatedIdentity) {
    return this.swapConsents.pending(user);
  }

  @ApiContract({ body: ShiftSwapConsentSchema, response: WorkflowInstanceSchema })
  @Post('shift-swaps/:id/consent')
  @Authenticated()
  @ApiOperation({ summary: 'Accept or decline taking over a shift' })
  answerSwapConsent(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) workflowId: string,
    @Body(new ZodValidationPipe(ShiftSwapConsentSchema)) payload: unknown,
  ) {
    return this.swapConsents.answer(user, workflowId, payload);
  }

  @ApiContract({ body: OvertimeApprovalRequestSchema, response: WorkflowInstanceSchema })
  @Post('overtime-approvals')
  @Authenticated()
  @ApiOperation({ summary: 'Create overtime approval workflow request' })
  createOvertimeApproval(
    @CurrentUser() user: AuthenticatedIdentity,
    @Body(new ZodValidationPipe(OvertimeApprovalRequestSchema)) payload: unknown,
  ): Promise<unknown> {
    return this.workflowsDomainService.createOvertimeApprovalWorkflow(user, payload);
  }

  @ApiContract({ query: WorkflowInboxQuerySchema, response: WorkflowInboxItemPageSchema })
  @Get('inbox')
  @Authenticated()
  @ApiOperation({ summary: 'List workflow inbox for authenticated approver/requester' })
  inbox(
    @CurrentUser() user: AuthenticatedIdentity,
    @Query(new ZodValidationPipe(WorkflowInboxQuerySchema))
    query: unknown,
  ): Promise<unknown> {
    return this.workflowsDomainService.workflowInbox(user, query);
  }

  @ApiContract({ response: WorkflowPolicyListSchema })
  @Get('policies')
  @Roles(Role.HR, Role.ADMIN)
  @ApiOperation({ summary: 'List active workflow policies (HR/Admin)' })
  policies(@CurrentUser() user: AuthenticatedIdentity): Promise<unknown> {
    return this.workflowsDomainService.listWorkflowPolicies(user);
  }

  @ApiContract({ response: WorkflowPolicySchema.nullable() })
  @Get('policies/:type')
  @Roles(Role.HR, Role.ADMIN)
  @ApiOperation({ summary: 'Get active policy for a workflow type (HR/Admin)' })
  policy(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('type', new ZodValidationPipe(WorkflowTypeSchema)) type: string,
  ): Promise<unknown> {
    return this.workflowsDomainService.getWorkflowPolicy(user, type);
  }

  @ApiContract({ response: WorkflowPolicyHistorySchema })
  @Get('policies/:type/history')
  @Roles(Role.HR, Role.ADMIN)
  @ApiOperation({ summary: 'List policy version history for a workflow type (HR/Admin)' })
  policyHistory(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('type', new ZodValidationPipe(WorkflowTypeSchema)) type: string,
  ): Promise<unknown> {
    return this.workflowsDomainService.listWorkflowPolicyHistory(user, type);
  }

  @ApiContract({ body: WorkflowPolicyUpsertSchema, response: WorkflowPolicySchema })
  @Put('policies/:type')
  @Roles(Role.HR, Role.ADMIN)
  @ApiOperation({ summary: 'Create new policy version for a workflow type (HR/Admin)' })
  upsertPolicy(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('type', new ZodValidationPipe(WorkflowTypeSchema)) type: string,
    @Body(new ZodValidationPipe(WorkflowPolicyUpsertSchema)) payload: unknown,
  ): Promise<unknown> {
    return this.workflowsDomainService.upsertWorkflowPolicy(user, type, payload);
  }

  @ApiContract({
    query: WorkflowDelegationQuerySchema,
    response: z.array(WorkflowDelegationRuleSchema),
  })
  @Get('delegations')
  @Roles(Role.HR, Role.ADMIN, Role.TEAM_LEAD, Role.SHIFT_PLANNER)
  @ApiOperation({ summary: 'List workflow delegation rules (HR/Admin all, leads their own)' })
  delegations(
    @CurrentUser() user: AuthenticatedIdentity,
    @Query(new ZodValidationPipe(WorkflowDelegationQuerySchema))
    query: { delegatorId?: string; workflowType?: string },
  ): Promise<unknown> {
    return this.workflowsDomainService.listWorkflowDelegations(user, query);
  }

  @ApiContract({
    query: WorkflowDelegationCandidateQuerySchema,
    response: WorkflowDelegationCandidateListSchema,
  })
  @Get('delegations/candidates')
  @Roles(Role.HR, Role.ADMIN, Role.TEAM_LEAD, Role.SHIFT_PLANNER)
  @ApiOperation({ summary: 'List who may be named as substitute (HR/Admin for anyone, or own)' })
  delegationCandidates(
    @CurrentUser() user: AuthenticatedIdentity,
    @Query() query: unknown,
  ): Promise<unknown> {
    return this.workflowsDomainService.listDelegationCandidates(user, query);
  }

  @ApiContract({ body: CreateWorkflowDelegationRuleSchema, response: WorkflowDelegationRuleSchema })
  @Post('delegations')
  @Roles(Role.HR, Role.ADMIN, Role.TEAM_LEAD, Role.SHIFT_PLANNER)
  @ApiOperation({ summary: 'Create workflow delegation rule (HR/Admin, or own)' })
  createDelegation(
    @CurrentUser() user: AuthenticatedIdentity,
    @Body(new ZodValidationPipe(CreateWorkflowDelegationRuleSchema)) payload: unknown,
  ): Promise<unknown> {
    return this.workflowsDomainService.createWorkflowDelegation(user, payload);
  }

  @ApiContract({ body: UpdateWorkflowDelegationRuleSchema, response: WorkflowDelegationRuleSchema })
  @Patch('delegations/:id')
  @Roles(Role.HR, Role.ADMIN, Role.TEAM_LEAD, Role.SHIFT_PLANNER)
  @ApiOperation({ summary: 'Update workflow delegation rule (HR/Admin, or own)' })
  updateDelegation(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) id: string,
    @Body(new ZodValidationPipe(UpdateWorkflowDelegationRuleSchema)) payload: unknown,
  ): Promise<unknown> {
    return this.workflowsDomainService.updateWorkflowDelegation(user, id, payload);
  }

  @Delete('delegations/:id')
  @Roles(Role.HR, Role.ADMIN, Role.TEAM_LEAD, Role.SHIFT_PLANNER)
  @ApiOperation({ summary: 'Delete workflow delegation rule (HR/Admin, or own)' })
  deleteDelegation(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) id: string,
  ): Promise<unknown> {
    return this.workflowsDomainService.deleteWorkflowDelegation(user, id);
  }

  @ApiContract({ response: WorkflowInboxItemSchema })
  @Get(':id')
  @Authenticated()
  @ApiOperation({ summary: 'Get workflow detail' })
  @ApiQuery({ name: 'actorAssignmentId', required: false, type: String })
  detail(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) workflowId: string,
    @Query('actorAssignmentId') actorAssignmentId?: string,
  ): Promise<unknown> {
    return this.workflowsDomainService.workflowDetail(user, workflowId, actorAssignmentId);
  }

  @ApiContract({ body: WorkflowDecisionBodySchema, response: WorkflowInstanceSchema })
  @Post(':id/decision')
  @Authenticated()
  @ApiOperation({ summary: 'Apply workflow action (approve/reject/delegate/cancel)' })
  @ApiQuery({ name: 'actorAssignmentId', required: false, type: String })
  decide(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) workflowId: string,
    @Body(new ZodValidationPipe(WorkflowDecisionBodySchema)) payload: unknown,
    @Query('actorAssignmentId') actorAssignmentId?: string,
  ): Promise<unknown> {
    return this.workflowsDomainService.decideWorkflow(user, workflowId, payload, actorAssignmentId);
  }
}
