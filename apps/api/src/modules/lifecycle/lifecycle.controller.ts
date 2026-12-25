/** Capability-scoped lifecycle administration, instances, tasks, and automation. */
import { Body, Controller, Get, Inject, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { LifecycleInstancePageSchema, LifecycleInstanceQuerySchema } from '@cueq/contracts';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import { Authenticated } from '../../platform/auth/decorators/authenticated.decorator.js';
import { CurrentUser } from '../../platform/auth/decorators/current-user.decorator.js';
import { ParseCuidPipe } from '../../platform/http/validation/parse-cuid.pipe.js';
import { ApiContract } from '../../platform/http/api-contract.decorator.js';
import { PersonHelper } from '../people/public.js';
import { LifecycleConfigurationService } from './lifecycle-configuration.service.js';
import { LifecycleInstanceService } from './lifecycle-instance.service.js';
import { LifecycleTaskService } from './lifecycle-task.service.js';

@ApiTags('lifecycle')
@ApiBearerAuth()
@Controller('v1/lifecycle')
export class LifecycleController {
  constructor(
    @Inject(PersonHelper) private readonly people: PersonHelper,
    @Inject(LifecycleConfigurationService)
    private readonly configuration: LifecycleConfigurationService,
    @Inject(LifecycleInstanceService) private readonly instances: LifecycleInstanceService,
    @Inject(LifecycleTaskService) private readonly tasks: LifecycleTaskService,
  ) {}

  private async actorId(user: AuthenticatedIdentity) {
    return (await this.people.personForUser(user)).id;
  }

  @Get('templates')
  @Authenticated()
  async templates(@CurrentUser() user: AuthenticatedIdentity, @Query() query: unknown) {
    return this.configuration.templates(await this.actorId(user), query);
  }

  @Post('templates')
  @Authenticated()
  async createTemplate(@CurrentUser() user: AuthenticatedIdentity, @Body() body: unknown) {
    return this.configuration.createTemplate(await this.actorId(user), body);
  }

  @Patch('templates/:id')
  @Authenticated()
  async editTemplate(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) templateId: string,
    @Body() body: unknown,
  ) {
    return this.configuration.editTemplate(await this.actorId(user), templateId, body);
  }

  @Post('templates/:id/activate')
  @Authenticated()
  @ApiOperation({
    summary: 'Activate a template version',
    description:
      'Older versions with the same code stay active, and so do their automation rules, unless `retireOlderVersions` is true. If they stay active and you add a rule for the new version, each appointment that matches both rules gets two checklists. With `retireOlderVersions`, older versions are retired and their rules switched off; running checklists continue. Rules are not carried over, so add one for the new version. The choice can also be made later by sending the request again.',
  })
  async activateTemplate(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) templateId: string,
    @Body() body: unknown,
  ) {
    return this.configuration.activateTemplate(await this.actorId(user), templateId, body);
  }

  @Post('templates/:id/retire')
  @Authenticated()
  @ApiOperation({
    summary: 'Retire a template and switch its automation rules off',
    description: 'Running checklists continue; new ones can no longer be started from it.',
  })
  async retireTemplate(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) templateId: string,
  ) {
    return this.configuration.retireTemplate(await this.actorId(user), templateId);
  }

  @Get('groups')
  @Authenticated()
  async groups(@CurrentUser() user: AuthenticatedIdentity, @Query() query: unknown) {
    return this.configuration.groups(await this.actorId(user), query);
  }

  @Post('groups')
  @Authenticated()
  async createGroup(@CurrentUser() user: AuthenticatedIdentity, @Body() body: unknown) {
    return this.configuration.createGroup(await this.actorId(user), body);
  }

  @Patch('groups/:id/members')
  @Authenticated()
  @ApiOperation({ summary: 'Add and remove members of a task group' })
  async updateGroupMembers(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) groupId: string,
    @Body() body: unknown,
  ) {
    return this.configuration.updateGroupMembers(await this.actorId(user), groupId, body);
  }

  @Get('automation')
  @Authenticated()
  async automations(@CurrentUser() user: AuthenticatedIdentity, @Query() query: unknown) {
    return this.configuration.automations(await this.actorId(user), query);
  }

  @Post('automation')
  @Authenticated()
  async createAutomation(@CurrentUser() user: AuthenticatedIdentity, @Body() body: unknown) {
    return this.configuration.createAutomation(await this.actorId(user), body);
  }

  @Patch('automation/:id')
  @Authenticated()
  @ApiOperation({
    summary: 'Switch an automation rule on or off',
    description:
      'The rule acts with the rights of whoever switched it on last, so sending `enabled: true` again renews the authorization. A rule that is switched on again also catches up on dates since it was created; add a new rule if that is not wanted.',
  })
  async updateAutomation(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) ruleId: string,
    @Body() body: unknown,
  ) {
    return this.configuration.updateAutomation(await this.actorId(user), ruleId, body);
  }

  @ApiContract({ query: LifecycleInstanceQuerySchema, response: LifecycleInstancePageSchema })
  @Get('instances')
  @Authenticated()
  async listInstances(@CurrentUser() user: AuthenticatedIdentity, @Query() query: unknown) {
    return this.instances.list(await this.actorId(user), query);
  }

  @Post('instances')
  @Authenticated()
  async activateInstance(@CurrentUser() user: AuthenticatedIdentity, @Body() body: unknown) {
    return this.instances.activate(await this.actorId(user), body);
  }

  @Get('instances/:id')
  @Authenticated()
  async instance(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) instanceId: string,
  ) {
    return this.instances.detail(await this.actorId(user), instanceId);
  }

  @Post('instances/:id/cancel')
  @Authenticated()
  @ApiOperation({
    summary: 'Cancel a checklist that is no longer needed',
    description: 'Its tasks leave all inboxes and reminders; their history stays readable.',
  })
  async cancelInstance(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) instanceId: string,
    @Body() body: unknown,
  ) {
    return this.instances.cancel(await this.actorId(user), instanceId, body);
  }

  @Get('tasks/inbox')
  @Authenticated()
  async taskInbox(@CurrentUser() user: AuthenticatedIdentity, @Query() query: unknown) {
    return this.tasks.inbox(await this.actorId(user), query);
  }

  @Post('tasks/:id/complete')
  @Authenticated()
  async completeTask(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) taskId: string,
    @Body() body: unknown,
  ) {
    return this.tasks.complete(await this.actorId(user), taskId, body);
  }

  @Get('tasks/:id/history')
  @Authenticated()
  async taskHistory(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) taskId: string,
    @Query() query: unknown,
  ) {
    return this.tasks.history(await this.actorId(user), taskId, query);
  }
}
