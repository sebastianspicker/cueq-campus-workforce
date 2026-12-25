/** Exposes the time-type catalogue to everyone and its upkeep to HR. */
import { Body, Controller, Get, Inject, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Role } from '@cueq/database';
import {
  CreateTimeTypeSchema,
  UpdateTimeTypeSchema,
  TimeTypeListQuerySchema,
  TimeTypeListSchema,
  TimeTypeSchema,
} from '@cueq/contracts';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import { CurrentUser } from '../../platform/auth/decorators/current-user.decorator.js';
import { Roles } from '../../platform/auth/decorators/roles.decorator.js';
import { ParseCuidPipe } from '../../platform/http/validation/parse-cuid.pipe.js';
import { ZodValidationPipe } from '../../platform/http/validation/zod-validation.pipe.js';
import { Authenticated } from '../../platform/auth/decorators/authenticated.decorator.js';
import { TimeTypesService } from './time-types.service.js';
import { ApiContract } from '../../platform/http/api-contract.decorator.js';

@ApiTags('time-types')
@ApiBearerAuth()
@Controller('v1/time-types')
export class TimeTypesController {
  constructor(@Inject(TimeTypesService) private readonly timeTypes: TimeTypesService) {}

  @ApiContract({ query: TimeTypeListQuerySchema, response: TimeTypeListSchema })
  @Get()
  @Authenticated()
  @ApiOperation({ summary: 'List time types ordered by code; HR may include switched-off ones' })
  list(@CurrentUser() user: AuthenticatedIdentity, @Query() query: unknown) {
    return this.timeTypes.listFor(user, query);
  }

  @ApiContract({ body: CreateTimeTypeSchema, response: TimeTypeSchema })
  @Post()
  @Roles(Role.HR, Role.ADMIN)
  @ApiOperation({ summary: 'Create a time type' })
  create(
    @CurrentUser() user: AuthenticatedIdentity,
    @Body(new ZodValidationPipe(CreateTimeTypeSchema)) payload: unknown,
  ) {
    return this.timeTypes.create(user, payload);
  }

  @ApiContract({ body: UpdateTimeTypeSchema, response: TimeTypeSchema })
  @Patch(':id')
  @Roles(Role.HR, Role.ADMIN)
  @ApiOperation({ summary: 'Rename, switch off or switch on a time type' })
  update(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) id: string,
    @Body(new ZodValidationPipe(UpdateTimeTypeSchema)) payload: unknown,
  ) {
    return this.timeTypes.update(user, id, payload);
  }
}
