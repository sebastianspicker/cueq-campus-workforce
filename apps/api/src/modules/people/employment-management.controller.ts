/** Appointment history and institutional configuration administration. */
import { Body, Controller, Get, Inject, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import { Authenticated } from '../../platform/auth/decorators/authenticated.decorator.js';
import { CurrentUser } from '../../platform/auth/decorators/current-user.decorator.js';
import { ParseCuidPipe } from '../../platform/http/validation/parse-cuid.pipe.js';
import { PersonHelper } from './person.helper.js';
import { EmploymentManagementService } from './employment-management.service.js';
import { EmploymentConfigurationService } from './employment-configuration.service.js';
import { ApiContract } from '../../platform/http/api-contract.decorator.js';
import {
  CursorQuerySchema,
  EmploymentAssignmentRecordSchema,
  EmploymentTermSchema,
  ExemptTermFromRecordingSchema,
  SetOpeningValuesSchema,
  WorkTimeModelOptionPageSchema,
} from '@cueq/contracts';

@ApiTags('employment')
@ApiBearerAuth()
@Controller('v1/employment')
export class EmploymentManagementController {
  constructor(
    @Inject(PersonHelper) private readonly people: PersonHelper,
    @Inject(EmploymentManagementService) private readonly employment: EmploymentManagementService,
    @Inject(EmploymentConfigurationService)
    private readonly configuration: EmploymentConfigurationService,
  ) {}

  @Get('assignments')
  @Authenticated()
  async list(@CurrentUser() user: AuthenticatedIdentity, @Query() query: unknown) {
    return this.employment.list((await this.people.personForUser(user)).id, query);
  }

  @Post('assignments')
  @Authenticated()
  async create(@CurrentUser() user: AuthenticatedIdentity, @Body() body: unknown) {
    return this.employment.create((await this.people.personForUser(user)).id, body);
  }

  @Get('assignments/:id/terms')
  @Authenticated()
  async terms(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) id: string,
    @Query() query: unknown,
  ) {
    return this.employment.terms((await this.people.personForUser(user)).id, id, query);
  }

  @Post('assignments/:id/terms')
  @Authenticated()
  @ApiOperation({
    summary: 'Append a term after the last one',
    description:
      'Records after the start of the term stay as they are. Days of later leave are counted again for the new working days and holidays. `review` lists leave whose days changed, and shifts and on-call rotations that stay in the old unit. Records that cross the start of the term are refused with `TERM_CONFLICTS`.',
  })
  async append(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.employment.appendTerm((await this.people.personForUser(user)).id, id, body);
  }

  @Post('assignments/:id/end-date')
  @Authenticated()
  @ApiOperation({
    summary: 'Set, move or remove the end date of an appointment',
    description:
      'The date is the last day of the appointment; null removes it. The last term is shortened or extended with it, and terms that would start after the new end are removed. Records after the new end are refused with `END_DATE_CONFLICTS`. The date may lie in the past while no closed period is affected.',
  })
  async changeEndDate(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.employment.changeEndDate((await this.people.personForUser(user)).id, id, body);
  }

  @ApiContract({ body: ExemptTermFromRecordingSchema, response: EmploymentTermSchema })
  @Post('terms/:id/exempt-from-recording')
  @Authenticated()
  @ApiOperation({
    summary: 'Exempt a running or coming term from time recording',
    description:
      'Needs a reason. Refused with `TERM_RECORDED_IN_CLOSED_MONTH` when an approved or exported month already has a time account for it.',
  })
  async exemptFromRecording(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.employment.exemptFromRecording(
      (await this.people.personForUser(user)).id,
      id,
      body,
    );
  }

  @ApiContract({ query: CursorQuerySchema, response: WorkTimeModelOptionPageSchema })
  @Get('work-time-models')
  @Authenticated()
  async workTimeModels(@CurrentUser() user: AuthenticatedIdentity, @Query() query: unknown) {
    const actorId = (await this.people.personForUser(user)).id;
    return this.configuration.list(actorId, 'workTimeModels', query);
  }

  @ApiContract({ body: SetOpeningValuesSchema, response: EmploymentAssignmentRecordSchema })
  @Post('assignments/:id/opening-values')
  @Authenticated()
  @ApiOperation({
    summary: 'Set or correct the opening balance and leave of an appointment',
    description:
      'Needs a reason. Refused with `OPENING_VALUES_LOCKED` once a month of the appointment has been approved or exported.',
  })
  async setOpeningValues(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.employment.setOpeningValues((await this.people.personForUser(user)).id, id, body);
  }

  @Get('groups')
  @Authenticated()
  async groups(@CurrentUser() user: AuthenticatedIdentity, @Query() query: unknown) {
    return this.configuration.list((await this.people.personForUser(user)).id, 'groups', query);
  }

  @Post('groups')
  @Authenticated()
  async createGroup(@CurrentUser() user: AuthenticatedIdentity, @Body() body: unknown) {
    return this.configuration.createGroup((await this.people.personForUser(user)).id, body);
  }

  @Get('calendars')
  @Authenticated()
  async calendars(@CurrentUser() user: AuthenticatedIdentity, @Query() query: unknown) {
    return this.configuration.list((await this.people.personForUser(user)).id, 'calendars', query);
  }

  @Post('calendars')
  @Authenticated()
  async createCalendar(@CurrentUser() user: AuthenticatedIdentity, @Body() body: unknown) {
    return this.configuration.createCalendar((await this.people.personForUser(user)).id, body);
  }
}
