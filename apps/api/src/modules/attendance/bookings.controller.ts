/** Exposes authenticated employee booking endpoints. */
import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Role } from '@cueq/database';
import {
  CreateBookingSchema,
  BookingPageSchema,
  BookingQuerySchema,
  BookingSchema,
} from '@cueq/contracts';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import { Authenticated } from '../../platform/auth/decorators/authenticated.decorator.js';
import { CurrentUser } from '../../platform/auth/decorators/current-user.decorator.js';
import { Roles } from '../../platform/auth/decorators/roles.decorator.js';
import { ParseCuidPipe } from '../../platform/http/validation/parse-cuid.pipe.js';
import { ZodValidationPipe } from '../../platform/http/validation/zod-validation.pipe.js';
import { BookingDomainService } from './booking-domain.service.js';
import { ApiContract } from '../../platform/http/api-contract.decorator.js';

/** HTTP boundary for employee bookings outside controlled integration and closing-correction paths. */
@ApiTags('bookings')
@ApiBearerAuth()
@Controller('v1/bookings')
export class BookingsController {
  constructor(
    @Inject(BookingDomainService)
    private readonly bookingService: BookingDomainService,
  ) {}

  @ApiContract({ query: BookingQuerySchema, response: BookingPageSchema })
  @Get('me')
  @Authenticated()
  @ApiOperation({ summary: 'List bookings for the authenticated user' })
  listMine(@CurrentUser() user: AuthenticatedIdentity, @Query() query: unknown) {
    return this.bookingService.listMyBookings(user, query);
  }

  @ApiContract({ response: BookingSchema })
  @Get(':id')
  @Roles(Role.EMPLOYEE, Role.TEAM_LEAD, Role.SHIFT_PLANNER, Role.HR, Role.ADMIN)
  @ApiOperation({ summary: 'Get a booking by ID' })
  getById(@CurrentUser() user: AuthenticatedIdentity, @Param('id', ParseCuidPipe) id: string) {
    return this.bookingService.getBookingById(user, id);
  }

  @ApiContract({ body: CreateBookingSchema, response: BookingSchema })
  @Post()
  @Authenticated()
  @ApiOperation({ summary: 'Create booking' })
  create(
    @CurrentUser() user: AuthenticatedIdentity,
    @Body(new ZodValidationPipe(CreateBookingSchema)) payload: unknown,
  ) {
    return this.bookingService.createBooking(user, payload);
  }

  @ApiContract({ response: BookingSchema })
  @Post(':id/end')
  @HttpCode(200)
  @Authenticated()
  @ApiOperation({ summary: 'End a running booking now' })
  end(@CurrentUser() user: AuthenticatedIdentity, @Param('id', ParseCuidPipe) id: string) {
    return this.bookingService.endBooking(user, id);
  }
}
