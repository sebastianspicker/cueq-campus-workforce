/** Exposes authorized on-call planning endpoints. */
import { Body, Controller, Delete, Get, Inject, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Role } from '@cueq/database';
import {
  CreateOnCallRotationSchema,
  UpdateOnCallRotationSchema,
  ListOnCallRotationsQuerySchema,
  CreateOnCallDeploymentSchema,
  ListOnCallDeploymentsQuerySchema,
  OnCallComplianceQuerySchema,
  AssignmentContextSchema,
  OnCallComplianceCheckSchema,
  OnCallDeploymentPageSchema,
  OnCallDeploymentSchema,
  UpdateOnCallDeploymentSchema,
  RemoveOnCallDeploymentSchema,
  OnCallDeploymentDeletedSchema,
  OnCallPeopleQuerySchema,
  OnCallPeopleSchema,
  OnCallRotationPageSchema,
  OnCallRotationSchema,
} from '@cueq/contracts';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import { Authenticated } from '../../platform/auth/decorators/authenticated.decorator.js';
import { CurrentUser } from '../../platform/auth/decorators/current-user.decorator.js';
import { Roles } from '../../platform/auth/decorators/roles.decorator.js';
import { ParseCuidPipe } from '../../platform/http/validation/parse-cuid.pipe.js';
import { ZodValidationPipe } from '../../platform/http/validation/zod-validation.pipe.js';
import { OncallDomainService } from './oncall-domain.service.js';
import { ApiContract } from '../../platform/http/api-contract.decorator.js';

const AppointmentComplianceQuerySchema = OnCallComplianceQuerySchema.and(AssignmentContextSchema);

/** HTTP boundary for on-call planning; domain writes observe organization and closing constraints. */
@ApiTags('oncall')
@ApiBearerAuth()
@Controller('v1/oncall')
export class OncallController {
  constructor(
    @Inject(OncallDomainService) private readonly oncallDomainService: OncallDomainService,
  ) {}

  @ApiContract({ body: CreateOnCallRotationSchema, response: OnCallRotationSchema })
  @Post('rotations')
  @Roles(Role.TEAM_LEAD, Role.SHIFT_PLANNER, Role.HR, Role.ADMIN)
  @ApiOperation({ summary: 'Create on-call rotation entry' })
  createRotation(
    @CurrentUser() user: AuthenticatedIdentity,
    @Body(new ZodValidationPipe(CreateOnCallRotationSchema)) payload: unknown,
  ) {
    return this.oncallDomainService.createOnCallRotation(user, payload);
  }

  @ApiContract({ query: OnCallPeopleQuerySchema, response: OnCallPeopleSchema })
  @Get('people')
  @Roles(Role.TEAM_LEAD, Role.SHIFT_PLANNER, Role.HR, Role.ADMIN)
  @ApiOperation({ summary: 'List who can be put on call in a unit' })
  listPeople(@CurrentUser() user: AuthenticatedIdentity, @Query() query: unknown) {
    return this.oncallDomainService.listOnCallPeople(user, query);
  }

  @ApiContract({ query: ListOnCallRotationsQuerySchema, response: OnCallRotationPageSchema })
  @Get('rotations')
  @Authenticated()
  @ApiOperation({ summary: 'List on-call rotations' })
  listRotations(
    @CurrentUser() user: AuthenticatedIdentity,
    @Query(new ZodValidationPipe(ListOnCallRotationsQuerySchema))
    query: Record<string, string | undefined>,
  ) {
    return this.oncallDomainService.listOnCallRotations(user, query);
  }

  @ApiContract({ body: UpdateOnCallRotationSchema, response: OnCallRotationSchema })
  @Patch('rotations/:id')
  @Roles(Role.TEAM_LEAD, Role.SHIFT_PLANNER, Role.HR, Role.ADMIN)
  @ApiOperation({ summary: 'Update on-call rotation entry' })
  updateRotation(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) rotationId: string,
    @Body(new ZodValidationPipe(UpdateOnCallRotationSchema)) payload: unknown,
  ) {
    return this.oncallDomainService.updateOnCallRotation(user, rotationId, payload);
  }

  @Delete('rotations/:id')
  @Roles(Role.TEAM_LEAD, Role.SHIFT_PLANNER, Role.HR, Role.ADMIN)
  @ApiOperation({ summary: 'Withdraw an on-call rotation that has not started' })
  deleteRotation(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) rotationId: string,
  ) {
    return this.oncallDomainService.deleteOnCallRotation(user, rotationId);
  }

  @ApiContract({ body: CreateOnCallDeploymentSchema, response: OnCallDeploymentSchema })
  @Post('deployments')
  @Roles(Role.EMPLOYEE, Role.TEAM_LEAD, Role.SHIFT_PLANNER, Role.HR, Role.ADMIN)
  @ApiOperation({ summary: 'Create on-call deployment entry' })
  createDeployment(
    @CurrentUser() user: AuthenticatedIdentity,
    @Body(new ZodValidationPipe(CreateOnCallDeploymentSchema)) payload: unknown,
  ) {
    return this.oncallDomainService.createOnCallDeployment(user, payload);
  }

  @ApiContract({ query: ListOnCallDeploymentsQuerySchema, response: OnCallDeploymentPageSchema })
  @Get('deployments')
  @Authenticated()
  @ApiOperation({ summary: 'List on-call deployments' })
  listDeployments(
    @CurrentUser() user: AuthenticatedIdentity,
    @Query(new ZodValidationPipe(ListOnCallDeploymentsQuerySchema))
    query: Record<string, string | undefined>,
  ) {
    return this.oncallDomainService.listOnCallDeployments(user, query);
  }

  @ApiContract({ body: UpdateOnCallDeploymentSchema, response: OnCallDeploymentSchema })
  @Patch('deployments/:id')
  @Roles(Role.EMPLOYEE, Role.TEAM_LEAD, Role.SHIFT_PLANNER, Role.HR, Role.ADMIN)
  @ApiOperation({ summary: 'Correct a recorded on-call deployment and its booking' })
  updateDeployment(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) deploymentId: string,
    @Body(new ZodValidationPipe(UpdateOnCallDeploymentSchema)) payload: unknown,
  ) {
    return this.oncallDomainService.updateOnCallDeployment(user, deploymentId, payload);
  }

  /** Not DELETE: the reason belongs in the body, because server logs keep the address. */
  @ApiContract({ body: RemoveOnCallDeploymentSchema, response: OnCallDeploymentDeletedSchema })
  @Post('deployments/:id/remove')
  @Roles(Role.EMPLOYEE, Role.TEAM_LEAD, Role.SHIFT_PLANNER, Role.HR, Role.ADMIN)
  @ApiOperation({ summary: 'Remove a recorded on-call deployment and its booking' })
  deleteDeployment(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) deploymentId: string,
    @Body(new ZodValidationPipe(RemoveOnCallDeploymentSchema)) payload: unknown,
  ) {
    return this.oncallDomainService.deleteOnCallDeployment(user, deploymentId, payload);
  }

  @ApiContract({ query: AppointmentComplianceQuerySchema, response: OnCallComplianceCheckSchema })
  @Get('compliance')
  @Authenticated()
  @ApiOperation({ summary: 'Evaluate on-call rest compliance' })
  compliance(
    @CurrentUser() user: AuthenticatedIdentity,
    @Query(new ZodValidationPipe(AppointmentComplianceQuerySchema))
    query: { personId?: string; nextShiftStart: string; assignmentId?: string },
  ) {
    return this.oncallDomainService.onCallCompliance(
      user,
      query.personId,
      query.nextShiftStart,
      query.assignmentId,
    );
  }
}
