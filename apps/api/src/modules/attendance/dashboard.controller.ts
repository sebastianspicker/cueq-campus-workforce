/** Exposes the authenticated caller's own working week. */
import { Controller, Get, Inject, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import { Authenticated } from '../../platform/auth/decorators/authenticated.decorator.js';
import { CurrentUser } from '../../platform/auth/decorators/current-user.decorator.js';
import { DashboardWeekService } from './dashboard-week.service.js';
import { ApiContract } from '../../platform/http/api-contract.decorator.js';
import { WeekPlanSchema, WeekQuerySchema } from '@cueq/contracts';

/** Read boundary for the caller's own working week. */
@ApiTags('dashboard')
@ApiBearerAuth()
@Controller('v1/dashboard')
export class DashboardController {
  constructor(
    @Inject(DashboardWeekService) private readonly dashboardWeekService: DashboardWeekService,
  ) {}

  @ApiContract({ query: WeekQuerySchema, response: WeekPlanSchema })
  @Get('week')
  @Authenticated()
  @ApiOperation({ summary: 'Get the working week of the authenticated employee' })
  getWeek(@CurrentUser() user: AuthenticatedIdentity, @Query() query: unknown) {
    return this.dashboardWeekService.week(user, query);
  }
}
