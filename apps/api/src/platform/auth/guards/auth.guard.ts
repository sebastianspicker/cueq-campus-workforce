/** Authentication boundary that validates bearer credentials and resolves them to a local person record. */
import type { CanActivate, ExecutionContext } from '@nestjs/common';
import {
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { AuthService } from '../auth.service.js';
import { bearerToken } from '../bearer-token.js';
import { PUBLIC_ROUTE_METADATA } from '../decorators/public.decorator.js';
import type { PrismaService } from '../../../persistence/prisma.service.js';
import type { AuditWriterPort } from '../../../application/ports/audit-writer.port.js';
import { resolveAuthenticatedPerson } from '../resolve-authenticated-person.js';

const DAY_MS = 86_400_000;

function resolutionErrorClass(error: unknown): string {
  return error instanceof Error ? error.constructor.name : 'UnknownError';
}

/** Rejects malformed or unresolved identities before handlers can access request.user. */
@Injectable()
export class AuthGuard implements CanActivate {
  private readonly logger = new Logger(AuthGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly authService: AuthService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditWriterPort,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const reflector = this.reflector ?? new Reflector();
    const isPublic = reflector.getAllAndOverride<boolean>(PUBLIC_ROUTE_METADATA, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest<{
      headers: Record<string, string | string[] | undefined>;
      user?: unknown;
    }>();

    const token = bearerToken(request.headers);
    const verifiedIdentity = await this.authService.verifyToken(token);

    try {
      const person = await resolveAuthenticatedPerson(this.prisma, verifiedIdentity);
      if (person.email.toLowerCase() !== verifiedIdentity.email.toLowerCase()) {
        await this.recordOtherEmail(person.id);
      }
      request.user = {
        ...verifiedIdentity,
        personId: person.id,
        role: person.role,
        organizationUnitId: person.organizationUnitId,
      };
    } catch (error) {
      const details = {
        event: 'auth_identity_resolution_failed',
        errorClass: resolutionErrorClass(error),
      };
      if (error instanceof NotFoundException) {
        this.logger.warn(details);
        throw new UnauthorizedException('Authenticated person could not be resolved.');
      }

      // A new token cannot help when the database does not answer.
      this.logger.error(details);
      throw new ServiceUnavailableException({
        code: 'SIGN_IN_UNAVAILABLE',
        message: 'Your sign-in could not be checked. Wait a moment and try again.',
        retryable: true,
      });
    }

    return true;
  }

  /** One entry per person and day, without the addresses. Two requests at once may write two. */
  private async recordOtherEmail(personId: string): Promise<void> {
    const entry = { action: 'IDENTITY_EMAIL_MISMATCH', entityType: 'Person', entityId: personId };
    const recorded = await this.prisma.auditEntry.findFirst({
      where: { ...entry, timestamp: { gt: new Date(Date.now() - DAY_MS) } },
      select: { id: true },
    });
    if (recorded) return;
    await this.audit.appendAudit({
      ...entry,
      actorId: personId,
      automatic: true,
      reason: 'The identity provider and the person record name different e-mail addresses.',
    });
  }
}
