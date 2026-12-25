import { parseRequest } from '../../platform/http/validation/zod-validation.pipe.js';
/** Administrator-managed grants for native HR capabilities. */
import {
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Inject,
  NotFoundException,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Role, type Prisma } from '@cueq/database';
import {
  CapabilityGrantQuerySchema,
  CreateCapabilityGrantSchema,
  DefaultCapabilitySchema,
  EnableDefaultCapabilitySchema,
  RevokeCapabilityGrantSchema,
} from '@cueq/contracts';
import { PrismaService } from '../../persistence/prisma.service.js';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import { CurrentUser } from '../../platform/auth/decorators/current-user.decorator.js';
import { Roles } from '../../platform/auth/decorators/roles.decorator.js';
import { ParseCuidPipe } from '../../platform/http/validation/parse-cuid.pipe.js';
import { cursorPage, cursorWhere } from '../../persistence/queries/cursor-page.js';
import { AuditHelper } from '../audit/public.js';
import { lockPersonWrites } from '../../platform/transactions/transaction-lock.helper.js';
import { PersonHelper } from './person.helper.js';
import { personNames } from './person-names.js';

@ApiTags('capabilities')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@Controller('v1/hr/capability-grants')
export class CapabilitiesController {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PersonHelper) private readonly people: PersonHelper,
    @Inject(AuditHelper) private readonly audit: AuditHelper,
  ) {}

  @Get()
  async list(@Query() query: unknown) {
    const parsed = parseRequest(CapabilityGrantQuerySchema, query);
    const rows = await this.prisma.capabilityGrant.findMany({
      where: {
        granteeId: parsed.granteeId,
        capability: parsed.capability,
        AND: [cursorWhere('createdAt', parsed.cursor), stateWhere(parsed.active)],
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: parsed.limit + 1,
    });
    const names = await grantNames(this.prisma, rows);
    return cursorPage(
      rows,
      parsed.limit,
      'createdAt',
      (row) => row.createdAt,
      (row) => ({
        ...row,
        granteeName: names.get(row.granteeId) ?? null,
        grantedByName: names.get(row.grantedById) ?? null,
        targetName: (row.targetId && names.get(row.targetId)) || null,
      }),
    );
  }

  @Post()
  async create(@CurrentUser() user: AuthenticatedIdentity, @Body() payload: unknown) {
    const actor = await this.people.personForUser(user);
    const parsed = parseRequest(CreateCapabilityGrantSchema, payload);
    if (parsed.granteeId === actor.id)
      throw new ForbiddenException({
        code: 'OWN_CAPABILITY_GRANT',
        message: 'You cannot grant or extend rights for yourself. Ask another administrator.',
      });
    return this.prisma.$transaction(async (tx) => {
      if (!(await tx.person.findUnique({ where: { id: parsed.granteeId }, select: { id: true } })))
        throw new NotFoundException('Grant recipient not found.');
      if (
        parsed.scope === 'PERSON' &&
        parsed.targetId &&
        !(await tx.person.findUnique({ where: { id: parsed.targetId }, select: { id: true } }))
      )
        throw new NotFoundException('Grant target not found.');
      if (
        parsed.scope === 'ORGANIZATION' &&
        parsed.targetId &&
        !(await tx.organizationUnit.findUnique({
          where: { id: parsed.targetId },
          select: { id: true },
        }))
      )
        throw new NotFoundException('Grant target not found.');
      if (
        parsed.scope === 'PROJECT' &&
        parsed.targetId &&
        !(await tx.project.findUnique({ where: { id: parsed.targetId }, select: { id: true } }))
      )
        throw new NotFoundException('Grant target not found.');
      await assertNotGrantedYet(tx, parsed);
      const grant = await tx.capabilityGrant.create({
        data: {
          ...parsed,
          activeFrom: new Date(parsed.activeFrom),
          activeTo: parsed.activeTo ? new Date(parsed.activeTo) : null,
          grantedById: actor.id,
        },
      });
      await this.audit.appendAudit(
        {
          actorId: actor.id,
          action: 'CAPABILITY_GRANTED',
          entityType: 'CapabilityGrant',
          entityId: grant.id,
          after: {
            granteeId: grant.granteeId,
            capability: grant.capability,
            scope: grant.scope,
            targetId: grant.targetId,
            activeFrom: grant.activeFrom.toISOString(),
            activeTo: grant.activeTo?.toISOString() ?? null,
          },
          reason: parsed.reason,
        },
        tx,
      );
      return grant;
    });
  }

  /** Rights every current staff member has for their own data. None until enabled here. */
  @Get('defaults')
  async listDefaults() {
    const items = await this.prisma.defaultCapability.findMany({
      orderBy: { capability: 'asc' },
      take: DefaultCapabilitySchema.options.length,
    });
    const names = await personNames(
      this.prisma,
      items.map((item) => item.enabledById),
    );
    return {
      items: items.map((item) => ({ ...item, enabledByName: names.get(item.enabledById) ?? null })),
      nextCursor: null,
    };
  }

  @Post('defaults')
  async enableDefault(@CurrentUser() user: AuthenticatedIdentity, @Body() payload: unknown) {
    const actor = await this.people.personForUser(user);
    const { capability, reason } = parseRequest(EnableDefaultCapabilitySchema, payload);
    return this.prisma.$transaction(async (tx) => {
      if (await tx.defaultCapability.findUnique({ where: { capability } }))
        throw new ConflictException({
          code: 'DEFAULT_CAPABILITY_ENABLED',
          message: 'This right is already switched on for everyone.',
        });
      const created = await tx.defaultCapability.create({
        data: { capability, reason, enabledById: actor.id },
      });
      await this.audit.appendAudit(
        {
          actorId: actor.id,
          action: 'DEFAULT_CAPABILITY_ENABLED',
          entityType: 'DefaultCapability',
          entityId: capability,
          after: { capability },
          reason,
        },
        tx,
      );
      return created;
    });
  }

  @Post('defaults/:capability/remove')
  async removeDefault(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('capability') name: string,
    @Body() payload?: unknown,
  ) {
    const actor = await this.people.personForUser(user);
    const capability = parseRequest(DefaultCapabilitySchema, name);
    const { reason } = parseRequest(RevokeCapabilityGrantSchema, payload ?? {});
    return this.prisma.$transaction(async (tx) => {
      const current = await tx.defaultCapability.findUnique({ where: { capability } });
      if (!current) throw new NotFoundException('This right is not switched on.');
      await tx.defaultCapability.delete({ where: { capability } });
      await this.audit.appendAudit(
        {
          actorId: actor.id,
          action: 'DEFAULT_CAPABILITY_DISABLED',
          entityType: 'DefaultCapability',
          entityId: capability,
          before: { capability, enabledById: current.enabledById },
          reason,
        },
        tx,
      );
      return current;
    });
  }

  @Post(':id/revoke')
  async revoke(
    @CurrentUser() user: AuthenticatedIdentity,
    @Param('id', ParseCuidPipe) id: string,
    @Body() payload?: unknown,
  ) {
    const actor = await this.people.personForUser(user);
    const { reason } = parseRequest(RevokeCapabilityGrantSchema, payload ?? {});
    return this.prisma.$transaction(async (tx) => {
      const grant = await tx.capabilityGrant.findUnique({ where: { id } });
      if (!grant) throw new NotFoundException('Grant not found.');
      if (grant.revokedAt) return grant;
      const revokedAt = new Date();
      const changed = await tx.capabilityGrant.updateMany({
        where: { id, revokedAt: null },
        data: { revokedAt },
      });
      const updated = await tx.capabilityGrant.findUniqueOrThrow({ where: { id } });
      if (changed.count === 0) return updated;
      await this.audit.appendAudit(
        {
          actorId: actor.id,
          action: 'CAPABILITY_REVOKED',
          entityType: 'CapabilityGrant',
          entityId: id,
          after: { revokedAt: updated.revokedAt?.toISOString() ?? null },
          reason,
        },
        tx,
      );
      return updated;
    });
  }
}

/** Grantee, grantor and target of each grant, by id. */
async function grantNames(
  prisma: PrismaService,
  rows: Array<{ granteeId: string; grantedById: string; scope: string; targetId: string | null }>,
) {
  const targets = (scope: string) =>
    rows.flatMap((row) => (row.scope === scope && row.targetId ? [row.targetId] : []));
  const [units, projects] = [targets('ORGANIZATION'), targets('PROJECT')];
  const names = await personNames(prisma, [
    ...rows.flatMap((row) => [row.granteeId, row.grantedById]),
    ...targets('PERSON'),
  ]);
  if (units.length)
    for (const unit of await prisma.organizationUnit.findMany({
      where: { id: { in: units } },
      select: { id: true, name: true },
    }))
      names.set(unit.id, unit.name);
  if (projects.length)
    for (const project of await prisma.project.findMany({
      where: { id: { in: projects } },
      select: { id: true, code: true, name: true },
    }))
      names.set(project.id, `${project.code} ${project.name}`);
  return names;
}

/** A second row would keep the access alive after the first one is revoked. */
async function assertNotGrantedYet(
  tx: Prisma.TransactionClient,
  grant: ReturnType<typeof CreateCapabilityGrantSchema.parse>,
) {
  // Two identical requests must not both find nothing.
  await lockPersonWrites(tx, [grant.granteeId]);
  const now = new Date();
  const from = new Date(grant.activeFrom);
  const overlapping = await tx.capabilityGrant.findFirst({
    where: {
      granteeId: grant.granteeId,
      capability: grant.capability,
      scope: grant.scope,
      targetId: grant.targetId,
      revokedAt: null,
      ...(grant.activeTo ? { activeFrom: { lt: new Date(grant.activeTo) } } : {}),
      OR: [{ activeTo: null }, { activeTo: { gt: from > now ? from : now } }],
    },
    select: { id: true },
  });
  if (overlapping)
    throw new ConflictException({
      code: 'CAPABILITY_GRANT_EXISTS',
      message:
        'This person already has this right for this period. Revoke the existing grant first.',
    });
}

/** `active` means usable now by its dates and revocation. */
function stateWhere(active: 'true' | 'false' | undefined) {
  if (!active) return {};
  const now = new Date();
  return active === 'true'
    ? {
        revokedAt: null,
        activeFrom: { lte: now },
        OR: [{ activeTo: null }, { activeTo: { gt: now } }],
      }
    : {
        OR: [{ revokedAt: { not: null } }, { activeFrom: { gt: now } }, { activeTo: { lte: now } }],
      };
}
