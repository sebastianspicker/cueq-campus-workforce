/** Exposes the authenticated identity's self-service profile. */
import { Controller, Get, Inject } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../platform/auth/decorators/current-user.decorator.js';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import { Authenticated } from '../../platform/auth/decorators/authenticated.decorator.js';
import { CapabilityHelper, PersonHelper } from '../people/public.js';
import { ApiContract } from '../../platform/http/api-contract.decorator.js';
import { UserProfileSchema } from '@cueq/contracts';

/** Authenticated self-service identity boundary. */
@ApiTags('auth')
@ApiBearerAuth()
@Controller('v1/me')
export class MeController {
  constructor(
    @Inject(PersonHelper) private readonly personHelper: PersonHelper,
    @Inject(CapabilityHelper) private readonly capabilities: CapabilityHelper,
  ) {}

  @ApiContract({ response: UserProfileSchema })
  @Get()
  @Authenticated()
  @ApiOperation({ summary: 'Get current authenticated user profile' })
  async getMe(@CurrentUser() user: AuthenticatedIdentity) {
    const person = await this.personHelper.personForUser(user);
    const [capabilities, supervises] = await Promise.all([
      this.capabilities.held(person.id),
      this.personHelper.supervises(person.id),
    ]);

    return {
      id: person.id,
      email: person.email,
      role: person.role,
      organizationUnitId: person.organizationUnitId,
      firstName: person.firstName,
      lastName: person.lastName,
      capabilities,
      supervises,
    };
  }
}
