/** Owns authorized on-call planning reads and closing-aware mutations. */
import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../../persistence/prisma.service.js';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import { AssignmentHelper, PersonHelper } from '../people/public.js';
import { AuditHelper, EventOutboxHelper } from '../audit/public.js';
import { TimeThresholdPolicyHelper } from '../policy/public.js';
import {
  INBOX_NOTIFICATIONS_PORT,
  type InboxNotificationsPort,
} from '../../application/ports/inbox-notifications.port.js';
import { ClosingLockHelper } from '../../platform/transactions/closing-lock.helper.js';
import {
  createOnCallDeploymentCommand,
  createOnCallRotationCommand,
  deleteOnCallDeploymentCommand,
  deleteOnCallRotationCommand,
  updateOnCallDeploymentCommand,
  updateOnCallRotationCommand,
} from './oncall-commands.js';
import { listOnCallPeople } from './oncall-people.js';
import { listOnCallDeployments, listOnCallRotations, onCallCompliance } from './oncall-queries.js';

/**
 * Provides on-call planning operations while enforcing organization scope, closing barriers, and audit history.
 */
@Injectable()
export class OncallDomainService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PersonHelper) private readonly personHelper: PersonHelper,
    @Inject(AssignmentHelper) private readonly assignmentHelper: AssignmentHelper,
    @Inject(AuditHelper) private readonly auditHelper: AuditHelper,
    @Inject(ClosingLockHelper) private readonly closingLockHelper: ClosingLockHelper,
    @Inject(EventOutboxHelper) private readonly eventOutboxHelper: EventOutboxHelper,
    @Inject(TimeThresholdPolicyHelper) private readonly thresholds: TimeThresholdPolicyHelper,
    @Inject(INBOX_NOTIFICATIONS_PORT) private readonly notifications: InboxNotificationsPort,
  ) {}

  private commandDependencies() {
    return {
      prisma: this.prisma,
      personHelper: this.personHelper,
      assignmentHelper: this.assignmentHelper,
      auditHelper: this.auditHelper,
      closingLockHelper: this.closingLockHelper,
      eventOutboxHelper: this.eventOutboxHelper,
      thresholds: this.thresholds,
      notifications: this.notifications,
    };
  }

  async createOnCallRotation(user: AuthenticatedIdentity, payload: unknown): Promise<unknown> {
    return createOnCallRotationCommand(this.commandDependencies(), user, payload);
  }

  async listOnCallPeople(user: AuthenticatedIdentity, query: unknown): Promise<unknown> {
    const actor = await this.personHelper.personForUser(user);
    return listOnCallPeople(this.prisma, user, actor, query);
  }

  async listOnCallRotations(user: AuthenticatedIdentity, query: unknown): Promise<unknown> {
    const actor = await this.personHelper.personForUser(user);
    return listOnCallRotations(this.prisma, this.assignmentHelper, user, actor, query);
  }

  async listOnCallDeployments(user: AuthenticatedIdentity, query: unknown): Promise<unknown> {
    const actor = await this.personHelper.personForUser(user);
    return listOnCallDeployments(this.prisma, this.assignmentHelper, user, actor, query);
  }

  async updateOnCallRotation(
    user: AuthenticatedIdentity,
    rotationId: string,
    payload: unknown,
  ): Promise<unknown> {
    return updateOnCallRotationCommand(this.commandDependencies(), user, rotationId, payload);
  }

  async deleteOnCallRotation(user: AuthenticatedIdentity, rotationId: string): Promise<unknown> {
    return deleteOnCallRotationCommand(this.commandDependencies(), user, rotationId);
  }

  async createOnCallDeployment(user: AuthenticatedIdentity, payload: unknown): Promise<unknown> {
    return createOnCallDeploymentCommand(this.commandDependencies(), user, payload);
  }

  async updateOnCallDeployment(
    user: AuthenticatedIdentity,
    deploymentId: string,
    payload: unknown,
  ): Promise<unknown> {
    return updateOnCallDeploymentCommand(this.commandDependencies(), user, deploymentId, payload);
  }

  async deleteOnCallDeployment(
    user: AuthenticatedIdentity,
    deploymentId: string,
    payload: unknown,
  ): Promise<unknown> {
    return deleteOnCallDeploymentCommand(this.commandDependencies(), user, deploymentId, payload);
  }

  async onCallCompliance(
    user: AuthenticatedIdentity,
    personId: string | undefined,
    nextShiftStart: string,
    assignmentId?: string,
  ): Promise<unknown> {
    const actor = await this.personHelper.personForUser(user);
    return onCallCompliance(
      this.prisma,
      this.assignmentHelper,
      user,
      actor,
      personId,
      nextShiftStart,
      assignmentId,
    );
  }
}
