/** Exposes administration endpoints for integration configuration and delivery state. */
import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Role } from '@cueq/database';
import {
  CreateWebhookEndpointSchema,
  OutboxQuerySchema,
  DeliveryQuerySchema,
  RequeueOutboxEventsResultSchema,
  RequeueOutboxEventsSchema,
  UpdateWebhookEndpointSchema,
  OutboxEventSchema,
  WebhookDeliverySchema,
  WebhookDispatchAcceptedSchema,
  WebhookDispatchJobSchema,
  WebhookEndpointSchema,
  WebhookEndpointWithSecretSchema,
} from '@cueq/contracts';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import { CurrentUser } from '../../platform/auth/decorators/current-user.decorator.js';
import { Roles } from '../../platform/auth/decorators/roles.decorator.js';
import { ParseCuidPipe } from '../../platform/http/validation/parse-cuid.pipe.js';
import { ZodValidationPipe } from '../../platform/http/validation/zod-validation.pipe.js';
import { WebhookDomainService } from './webhook-domain.service.js';
import { ApiContract } from '../../platform/http/api-contract.decorator.js';
import { z } from 'zod';

/** Administration boundary for integration configuration; secrets stay outside normal response payloads. */
@ApiTags('integrations')
@ApiBearerAuth()
@Roles(Role.HR, Role.ADMIN)
@Controller('v1/integrations')
export class IntegrationsController {
  constructor(
    @Inject(WebhookDomainService) private readonly webhookService: WebhookDomainService,
  ) {}

  @ApiContract({ body: CreateWebhookEndpointSchema, response: WebhookEndpointWithSecretSchema })
  @Post('webhooks/endpoints')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Register a webhook endpoint' })
  createEndpoint(
    @CurrentUser() user: AuthenticatedIdentity,
    @Body(new ZodValidationPipe(CreateWebhookEndpointSchema)) payload: unknown,
  ) {
    return this.webhookService.createWebhookEndpoint(user, payload);
  }

  @ApiContract({ response: z.array(WebhookEndpointSchema) })
  @Get('webhooks/endpoints')
  @ApiOperation({ summary: 'List webhook endpoints' })
  listEndpoints(@CurrentUser() user: AuthenticatedIdentity) {
    return this.webhookService.listWebhookEndpoints(user);
  }

  @ApiContract({ body: UpdateWebhookEndpointSchema, response: WebhookEndpointSchema })
  @Patch('webhooks/endpoints/:id')
  @Roles(Role.ADMIN)
  @ApiOperation({ summary: 'Activate or deactivate a webhook endpoint' })
  setEndpointActive(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) id: string,
    @Body() payload: unknown,
  ) {
    return this.webhookService.setWebhookEndpointActive(user, id, payload);
  }

  @ApiContract({ response: WebhookEndpointWithSecretSchema })
  @Post('webhooks/endpoints/:id/rotate-secret')
  @Roles(Role.ADMIN)
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Replace the signing secret and return the new one once' })
  rotateSecret(@CurrentUser() user: AuthenticatedIdentity, @Param('id', ParseCuidPipe) id: string) {
    return this.webhookService.rotateWebhookSecret(user, id);
  }

  @ApiContract({ body: RequeueOutboxEventsSchema, response: RequeueOutboxEventsResultSchema })
  @Post('events/outbox/requeue')
  @Roles(Role.ADMIN)
  @HttpCode(200)
  @ApiOperation({ summary: 'Put events that have used up their attempts back in the queue' })
  requeue(@CurrentUser() user: AuthenticatedIdentity, @Body() payload: unknown) {
    return this.webhookService.requeueOutboxEvents(user, payload);
  }

  @ApiContract({ query: OutboxQuerySchema, response: z.array(OutboxEventSchema) })
  @Get('events/outbox')
  @ApiOperation({ summary: 'List outbox domain events' })
  outbox(
    @CurrentUser() user: AuthenticatedIdentity,
    @Query(new ZodValidationPipe(OutboxQuerySchema))
    query: Record<string, string | undefined>,
  ): Promise<unknown> {
    return this.webhookService.listOutboxEvents(user, query);
  }

  @ApiContract({ response: WebhookDispatchAcceptedSchema })
  @Post('webhooks/dispatch')
  @Roles(Role.ADMIN)
  @HttpCode(202)
  @ApiOperation({ summary: 'Dispatch pending outbox events to subscribed endpoints' })
  dispatch(@CurrentUser() user: AuthenticatedIdentity) {
    return this.webhookService.dispatchWebhooks(user);
  }

  @ApiContract({ response: WebhookDispatchJobSchema })
  @Get('webhooks/dispatch-jobs/:id')
  @Roles(Role.ADMIN)
  @ApiOperation({ summary: 'Read a durable dispatch job' })
  dispatchJob(@CurrentUser() user: AuthenticatedIdentity, @Param('id', ParseCuidPipe) id: string) {
    return this.webhookService.getDispatchJob(user, id);
  }

  @ApiContract({ query: DeliveryQuerySchema, response: z.array(WebhookDeliverySchema) })
  @Get('webhooks/deliveries')
  @ApiOperation({ summary: 'List webhook delivery attempts' })
  deliveries(
    @CurrentUser() user: AuthenticatedIdentity,
    @Query(new ZodValidationPipe(DeliveryQuerySchema))
    query: Record<string, string | undefined>,
  ): Promise<unknown> {
    return this.webhookService.listWebhookDeliveries(user, query);
  }
}
