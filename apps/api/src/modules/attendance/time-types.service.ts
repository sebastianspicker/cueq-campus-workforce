/** Owns the configured time types; readers of old bookings see switched-off ones too. */
import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { TimeType } from '@cueq/database';
import {
  CreateTimeTypeSchema,
  TimeTypeListQuerySchema,
  TimeTypeListSchema,
  TimeTypeSchema,
  UpdateTimeTypeSchema,
} from '@cueq/contracts';
import { PrismaService } from '../../persistence/prisma.service.js';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import { parseRequest } from '../../platform/http/validation/zod-validation.pipe.js';
import { AuditHelper } from '../audit/public.js';
import { HR_LIKE_ROLES, PersonHelper, assertHrLikeRole } from '../people/public.js';

/** Clocking in books WORK and a call-out books DEPLOYMENT. */
const REQUIRED_CODES = new Set(['WORK', 'DEPLOYMENT']);

function toDto(row: TimeType) {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    nameEn: row.nameEn,
    category: row.category,
    isActive: row.isActive,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

const auditState = ({ code, name, nameEn, category, isActive }: TimeType) => ({
  code,
  name,
  nameEn,
  category,
  isActive,
});

@Injectable()
export class TimeTypesService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PersonHelper) private readonly personHelper: PersonHelper,
    @Inject(AuditHelper) private readonly auditHelper: AuditHelper,
  ) {}

  async listActive(): Promise<unknown> {
    return this.list({ isActive: true });
  }

  /** HR also sees switched-off types, to switch them on again. */
  async listFor(user: AuthenticatedIdentity, query: unknown): Promise<unknown> {
    const { includeInactive } = parseRequest(TimeTypeListQuerySchema, query);
    return includeInactive === 'true' && HR_LIKE_ROLES.has(user.role)
      ? this.list({})
      : this.listActive();
  }

  private async list(where: { isActive?: boolean }) {
    const rows = await this.prisma.timeType.findMany({ where, orderBy: { code: 'asc' } });
    return TimeTypeListSchema.parse(rows.map(toDto));
  }

  async create(user: AuthenticatedIdentity, payload: unknown) {
    assertHrLikeRole(user);
    const actor = await this.personHelper.personForUser(user);
    const parsed = parseRequest(CreateTimeTypeSchema, payload);
    return this.prisma.$transaction(async (tx) => {
      if (await tx.timeType.findUnique({ where: { code: parsed.code } })) {
        throw new ConflictException({
          code: 'TIME_TYPE_CODE_TAKEN',
          message: 'A time type with this code exists already. Choose another code or rename it.',
        });
      }
      const created = await tx.timeType.create({ data: parsed });
      await this.auditHelper.appendAudit(
        {
          actorId: actor.id,
          action: 'TIME_TYPE_CREATED',
          entityType: 'TimeType',
          entityId: created.id,
          after: auditState(created),
        },
        tx,
      );
      return TimeTypeSchema.parse(toDto(created));
    });
  }

  async update(user: AuthenticatedIdentity, id: string, payload: unknown) {
    assertHrLikeRole(user);
    const actor = await this.personHelper.personForUser(user);
    const parsed = parseRequest(UpdateTimeTypeSchema, payload);
    return this.prisma.$transaction(async (tx) => {
      const current = await tx.timeType.findUnique({ where: { id } });
      if (!current) throw new NotFoundException('Time type not found.');
      if (parsed.isActive === false && REQUIRED_CODES.has(current.code)) {
        throw new ConflictException({
          code: 'TIME_TYPE_REQUIRED',
          message:
            'cueq books this time type by itself, so it stays switched on. Rename it instead.',
        });
      }
      const updated = await tx.timeType.update({ where: { id }, data: parsed });
      await this.auditHelper.appendAudit(
        {
          actorId: actor.id,
          action: 'TIME_TYPE_UPDATED',
          entityType: 'TimeType',
          entityId: id,
          before: auditState(current),
          after: auditState(updated),
        },
        tx,
      );
      return TimeTypeSchema.parse(toDto(updated));
    });
  }
}
