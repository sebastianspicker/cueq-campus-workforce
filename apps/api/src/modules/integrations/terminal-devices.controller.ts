/** Exposes terminal registration; HR may read the list, only administrators change it. */
import { Body, Controller, Get, Inject, Param, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Role } from '@cueq/database';
import {
  RegisterTerminalDeviceSchema,
  TerminalDeviceSchema,
  UpdateTerminalDeviceSchema,
} from '@cueq/contracts';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import { CurrentUser } from '../../platform/auth/decorators/current-user.decorator.js';
import { Roles } from '../../platform/auth/decorators/roles.decorator.js';
import { ParseCuidPipe } from '../../platform/http/validation/parse-cuid.pipe.js';
import { TerminalDevicesService } from './terminal-devices.service.js';
import { ApiContract } from '../../platform/http/api-contract.decorator.js';
import { z } from 'zod';

@ApiTags('terminal-sync')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@Controller('v1/terminal/devices')
export class TerminalDevicesController {
  constructor(@Inject(TerminalDevicesService) private readonly devices: TerminalDevicesService) {}

  @ApiContract({ response: z.array(TerminalDeviceSchema) })
  @Get()
  @Roles(Role.HR, Role.ADMIN)
  @ApiOperation({ summary: 'List registered terminals' })
  list() {
    return this.devices.list();
  }

  @ApiContract({ body: RegisterTerminalDeviceSchema, response: TerminalDeviceSchema })
  @Post()
  @ApiOperation({ summary: 'Register a terminal' })
  register(@CurrentUser() user: AuthenticatedIdentity, @Body() payload: unknown) {
    return this.devices.register(user, payload);
  }

  @ApiContract({ body: UpdateTerminalDeviceSchema, response: TerminalDeviceSchema })
  @Patch(':id')
  @ApiOperation({ summary: 'Activate or deactivate a terminal' })
  setActive(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) id: string,
    @Body() payload: unknown,
  ) {
    return this.devices.setActive(user, id, payload);
  }
}
