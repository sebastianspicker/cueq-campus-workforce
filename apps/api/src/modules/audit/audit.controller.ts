import { nativeAuditVisibilityWhere } from '../../application/audit/native-audit-visibility.js';
import { resolveAuthenticatedPerson } from '../../platform/auth/resolve-authenticated-person.js';
import { cursorPage, cursorWhere } from '../../persistence/queries/cursor-page.js';
/** Exposes authorized, filtered reads of immutable audit entries. */
import { Controller, Get, Inject, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Role } from '@cueq/database';
import {
  AuditEntriesQuerySchema,
  type AuditEntriesQuery,
  type AuditEntriesResult,
  AuditEntriesResultSchema,
} from '@cueq/contracts';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import { CurrentUser } from '../../platform/auth/decorators/current-user.decorator.js';
import { Roles } from '../../platform/auth/decorators/roles.decorator.js';
import {
  parseRequest,
  ZodValidationPipe,
} from '../../platform/http/validation/zod-validation.pipe.js';
import { PrismaService } from '../../persistence/prisma.service.js';
import { toAuditEntryItem } from './audit-entry.mapper.js';
import { ApiContract } from '../../platform/http/api-contract.decorator.js';

/** Read-only audit-trail boundary; access filtering protects employment-data visibility. */
@ApiTags('audit')
@ApiBearerAuth()
@Controller('v1/audit-entries')
export class AuditController {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  private buildDateWindowFilter({ from, to }: AuditEntriesQuery) {
    return from || to
      ? {
          timestamp: {
            ...(from ? { gte: new Date(from) } : {}),
            ...(to ? { lte: new Date(to) } : {}),
          },
        }
      : {};
  }

  private buildExactFilters({ action, entityType, actorId, entityId }: AuditEntriesQuery) {
    return {
      ...(action ? { action } : {}),
      ...(entityType ? { entityType } : {}),
      ...(actorId ? { actorId } : {}),
      ...(entityId ? { entityId } : {}),
    };
  }

  @ApiContract({ query: AuditEntriesQuerySchema, response: AuditEntriesResultSchema })
  @Get()
  @Roles(Role.HR, Role.ADMIN, Role.DATA_PROTECTION)
  @ApiOperation({
    summary: 'Browse audit entries with optional filters',
    description:
      'Returns a paginated, filterable list of audit entries. ' +
      'Access is restricted to HR, ADMIN, and DATA_PROTECTION roles.',
  })
  async listAuditEntries(
    @CurrentUser() user: AuthenticatedIdentity,
    @Query(new ZodValidationPipe(AuditEntriesQuerySchema)) query: unknown,
  ): Promise<AuditEntriesResult> {
    const parsed = parseRequest(AuditEntriesQuerySchema, query);
    const where = {
      ...this.buildDateWindowFilter(parsed),
      ...this.buildExactFilters(parsed),
    };

    const actor = await resolveAuthenticatedPerson(this.prisma, user);
    const visibility = await nativeAuditVisibilityWhere(this.prisma, actor.id);
    const rows = await this.prisma.auditEntry.findMany({
      where: { AND: [where, visibility, cursorWhere('timestamp', parsed.cursor, 'desc')] },
      orderBy: [{ timestamp: 'desc' }, { id: 'desc' }],
      take: parsed.limit + 1,
      select: {
        id: true,
        timestamp: true,
        actorId: true,
        action: true,
        entityType: true,
        entityId: true,
        reason: true,
        automatic: true,
        before: true,
        after: true,
      },
    });
    const people = await this.prisma.person.findMany({
      where: { id: { in: [...new Set(rows.map((row) => row.actorId))] } },
      select: { id: true, firstName: true, lastName: true },
    });
    const names = new Map(people.map((row) => [row.id, `${row.firstName} ${row.lastName}`]));
    return cursorPage(
      rows,
      parsed.limit,
      'timestamp',
      (row) => row.timestamp,
      (entry) => toAuditEntryItem(entry, names),
    );
  }
}
