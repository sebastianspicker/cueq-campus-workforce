/** Exposes authorized roster and shift-planning endpoints. */
import { Body, Controller, Delete, Get, Inject, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Role } from '@cueq/database';
import {
  CreateRosterSchema,
  CreateShiftSchema,
  UpdateShiftSchema,
  AssignShiftSchema,
  AssignmentContextSchema,
  AssignmentOptionPageSchema,
  OwnShiftsQuerySchema,
  OwnShiftsResponseSchema,
  PlanVsActualResponseSchema,
  RosterChangeQuerySchema,
  RosterDeleteResponseSchema,
  RosterDetailSchema,
  RosterListQuerySchema,
  RosterPageSchema,
  RosterPublishResponseSchema,
  RosterShiftDetailSchema,
  RosterUnassignResponseSchema,
  ShiftAssignmentSchema,
} from '@cueq/contracts';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import { CurrentUser } from '../../platform/auth/decorators/current-user.decorator.js';
import { Roles } from '../../platform/auth/decorators/roles.decorator.js';
import { ParseCuidPipe } from '../../platform/http/validation/parse-cuid.pipe.js';
import { ZodValidationPipe } from '../../platform/http/validation/zod-validation.pipe.js';
import { RosterDomainService } from './roster-domain.service.js';
import { ApiContract } from '../../platform/http/api-contract.decorator.js';
import { RosterMemberAssignmentsQuerySchema } from './roster-query.helper.js';

// The two appointment ids of this route differ: the path names the shift assignment to remove.
const UnassignShiftQuerySchema = RosterChangeQuerySchema.and(AssignmentContextSchema);

/** HTTP boundary for draft roster editing, assignment, publication, and closing-aware reads. */
@ApiTags('roster')
@ApiBearerAuth()
@Controller('v1/rosters')
export class RostersController {
  constructor(@Inject(RosterDomainService) private readonly rosterService: RosterDomainService) {}

  @ApiContract({ body: CreateRosterSchema, response: RosterDetailSchema })
  @Post()
  @Roles(Role.SHIFT_PLANNER, Role.HR, Role.ADMIN)
  @ApiOperation({ summary: 'Create draft roster' })
  createRoster(
    @CurrentUser() user: AuthenticatedIdentity,
    @Body(new ZodValidationPipe(CreateRosterSchema)) payload: unknown,
  ) {
    return this.rosterService.createRoster(user, payload);
  }

  @ApiContract({ query: RosterListQuerySchema, response: RosterPageSchema })
  @Get()
  @Roles(Role.TEAM_LEAD, Role.SHIFT_PLANNER, Role.HR, Role.ADMIN)
  @ApiOperation({ summary: 'List rosters by unit, status and period' })
  list(@CurrentUser() user: AuthenticatedIdentity, @Query() query: unknown) {
    return this.rosterService.listRosters(user, query);
  }

  @ApiContract({ query: OwnShiftsQuerySchema, response: OwnShiftsResponseSchema })
  @Get('mine')
  @Roles(Role.EMPLOYEE, Role.TEAM_LEAD, Role.SHIFT_PLANNER, Role.HR, Role.ADMIN)
  @ApiOperation({ summary: 'List own shifts of published rosters in a time range' })
  mine(@CurrentUser() user: AuthenticatedIdentity, @Query() query: unknown) {
    return this.rosterService.ownShifts(user, query);
  }

  @ApiContract({ query: RosterChangeQuerySchema, response: RosterDeleteResponseSchema })
  @Delete(':id')
  @Roles(Role.SHIFT_PLANNER, Role.HR, Role.ADMIN)
  @ApiOperation({ summary: 'Delete a draft or empty roster' })
  deleteRoster(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) rosterId: string,
    @Query() query: unknown,
  ) {
    return this.rosterService.deleteRoster(user, rosterId, query);
  }

  @ApiContract({ query: AssignmentContextSchema, response: RosterDetailSchema })
  @Get('current')
  @Roles(Role.EMPLOYEE, Role.TEAM_LEAD, Role.SHIFT_PLANNER, Role.HR, Role.ADMIN)
  @ApiOperation({ summary: 'Get currently active roster for authenticated user organization unit' })
  current(@CurrentUser() user: AuthenticatedIdentity, @Query() query: unknown) {
    return this.rosterService.currentRoster(user, query);
  }

  @ApiContract({ response: RosterDetailSchema })
  @Get(':id')
  @Roles(Role.TEAM_LEAD, Role.SHIFT_PLANNER, Role.HR, Role.ADMIN)
  @ApiOperation({ summary: 'Get roster detail with shifts and assignments' })
  byId(@CurrentUser() user: AuthenticatedIdentity, @Param('id', ParseCuidPipe) rosterId: string) {
    return this.rosterService.rosterById(user, rosterId);
  }

  @ApiContract({ query: RosterMemberAssignmentsQuerySchema, response: AssignmentOptionPageSchema })
  @Get(':id/members/:personId/assignments')
  @Roles(Role.TEAM_LEAD, Role.SHIFT_PLANNER, Role.HR, Role.ADMIN)
  @ApiOperation({ summary: 'List eligible appointments for one roster member and interval' })
  memberAssignments(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) rosterId: string,
    @Param('personId', ParseCuidPipe) personId: string,
    @Query() query: unknown,
  ) {
    return this.rosterService.rosterMemberAssignmentOptions(user, rosterId, personId, query);
  }

  @ApiContract({ body: CreateShiftSchema, response: RosterShiftDetailSchema })
  @Post(':id/shifts')
  @Roles(Role.SHIFT_PLANNER, Role.HR, Role.ADMIN)
  @ApiOperation({ summary: 'Create shift in draft roster' })
  createShift(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) rosterId: string,
    @Body(new ZodValidationPipe(CreateShiftSchema)) payload: unknown,
  ) {
    return this.rosterService.createRosterShift(user, rosterId, payload);
  }

  @ApiContract({ body: UpdateShiftSchema, response: RosterShiftDetailSchema })
  @Patch(':id/shifts/:shiftId')
  @Roles(Role.SHIFT_PLANNER, Role.HR, Role.ADMIN)
  @ApiOperation({ summary: 'Update shift in draft roster' })
  updateShift(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) rosterId: string,
    @Param('shiftId', ParseCuidPipe) shiftId: string,
    @Body(new ZodValidationPipe(UpdateShiftSchema)) payload: unknown,
  ) {
    return this.rosterService.updateRosterShift(user, rosterId, shiftId, payload);
  }

  @ApiContract({ query: RosterChangeQuerySchema })
  @Delete(':id/shifts/:shiftId')
  @Roles(Role.SHIFT_PLANNER, Role.HR, Role.ADMIN)
  @ApiOperation({ summary: 'Delete shift from draft roster' })
  deleteShift(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) rosterId: string,
    @Param('shiftId', ParseCuidPipe) shiftId: string,
    @Query() query: unknown,
  ) {
    return this.rosterService.deleteRosterShift(user, rosterId, shiftId, query);
  }

  @ApiContract({ body: AssignShiftSchema, response: ShiftAssignmentSchema })
  @Post(':id/shifts/:shiftId/assignments')
  @Roles(Role.SHIFT_PLANNER, Role.HR, Role.ADMIN)
  @ApiOperation({ summary: 'Assign person to shift in draft roster' })
  assignShift(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) rosterId: string,
    @Param('shiftId', ParseCuidPipe) shiftId: string,
    @Body(new ZodValidationPipe(AssignShiftSchema)) payload: unknown,
  ) {
    return this.rosterService.assignRosterShift(user, rosterId, shiftId, payload);
  }

  @ApiContract({ query: UnassignShiftQuerySchema, response: RosterUnassignResponseSchema })
  @Delete(':id/shifts/:shiftId/assignments/:assignmentId')
  @Roles(Role.SHIFT_PLANNER, Role.HR, Role.ADMIN)
  @ApiOperation({ summary: 'Remove person assignment from shift in draft roster' })
  unassignShift(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) rosterId: string,
    @Param('shiftId', ParseCuidPipe) shiftId: string,
    @Param('assignmentId', ParseCuidPipe) assignmentId: string,
    @Query('assignmentId') employmentAssignmentId?: string,
    @Query('reason') reason?: string,
  ) {
    return this.rosterService.unassignRosterShift(
      user,
      rosterId,
      shiftId,
      assignmentId,
      employmentAssignmentId,
      { reason },
    );
  }

  @ApiContract({ response: RosterPublishResponseSchema })
  @Post(':id/publish')
  @Roles(Role.SHIFT_PLANNER, Role.HR, Role.ADMIN)
  @ApiOperation({ summary: 'Publish draft roster after min-staffing checks' })
  publish(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) rosterId: string,
  ) {
    return this.rosterService.publishRoster(user, rosterId);
  }

  @ApiContract({ response: PlanVsActualResponseSchema })
  @Get(':id/plan-vs-actual')
  @Roles(Role.TEAM_LEAD, Role.SHIFT_PLANNER, Role.HR, Role.ADMIN)
  @ApiOperation({ summary: 'Compute plan-vs-actual compliance for roster' })
  planVsActual(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) rosterId: string,
  ) {
    return this.rosterService.rosterPlanVsActual(user, rosterId);
  }
}
