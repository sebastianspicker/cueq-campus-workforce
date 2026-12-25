/** Descriptive relationships between people; they never grant access. */
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { PersonnelRelationship } from '@cueq/database';
import { CreatePersonnelRelationshipSchema, EndPersonnelRelationshipSchema } from '@cueq/contracts';
import { PrismaService } from '../../persistence/prisma.service.js';
import { parseRequest } from '../../platform/http/validation/zod-validation.pipe.js';
import { lockPersonWrites } from '../../platform/transactions/transaction-lock.helper.js';
import { AuditHelper } from '../audit/public.js';
import { assertPersonnelScope } from './personnel-scope.js';

@Injectable()
export class PersonnelRelationshipsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditHelper) private readonly audit: AuditHelper,
  ) {}

  async create(actorId: string, payload: unknown) {
    const input = parseRequest(CreatePersonnelRelationshipSchema, payload);
    const effectiveFrom = new Date(input.effectiveFrom);
    const effectiveTo = input.effectiveTo ? new Date(input.effectiveTo) : null;
    return this.prisma.$transaction(async (tx) => {
      await lockPersonWrites(tx, [input.subjectPersonId, input.relatedPersonId]);
      await assertPersonnelScope(tx, actorId, 'personnel.manage', input.subjectPersonId);
      await assertPersonnelScope(tx, actorId, 'personnel.read', input.relatedPersonId);
      const overlapping = await tx.personnelRelationship.findFirst({
        where: {
          subjectPersonId: input.subjectPersonId,
          relatedPersonId: input.relatedPersonId,
          kind: input.kind,
          ...(effectiveTo ? { effectiveFrom: { lt: effectiveTo } } : {}),
          OR: [{ effectiveTo: null }, { effectiveTo: { gt: effectiveFrom } }],
        },
        select: { id: true },
      });
      if (overlapping)
        throw new ConflictException({
          code: 'RELATIONSHIP_EXISTS',
          message: 'This relationship already exists for this time. End the existing one first.',
        });
      const relationship = await tx.personnelRelationship.create({
        data: { ...input, effectiveFrom, effectiveTo },
      });
      await this.audit.appendAudit(
        {
          actorId,
          action: 'PERSONNEL_RELATIONSHIP_CREATED',
          entityType: 'PersonnelRelationship',
          entityId: relationship.id,
          after: auditFields(relationship),
        },
        tx,
      );
      return relationship;
    });
  }

  async end(actorId: string, id: string, payload: unknown) {
    const effectiveTo = new Date(parseRequest(EndPersonnelRelationshipSchema, payload).effectiveTo);
    return this.prisma.$transaction(async (tx) => {
      const initial = await tx.personnelRelationship.findUnique({ where: { id } });
      if (!initial) throw new NotFoundException('Relationship not found.');
      await lockPersonWrites(tx, [initial.subjectPersonId, initial.relatedPersonId]);
      await assertPersonnelScope(tx, actorId, 'personnel.manage', initial.subjectPersonId);
      const current = await tx.personnelRelationship.findUnique({ where: { id } });
      if (!current) throw new NotFoundException('Relationship not found.');
      if (effectiveTo <= current.effectiveFrom)
        throw new BadRequestException('The end has to be after the start of the relationship.');
      // A later end could overlap an entry made since; that case is a new relationship.
      if (current.effectiveTo && effectiveTo > current.effectiveTo)
        throw new ConflictException({
          code: 'RELATIONSHIP_ALREADY_ENDED',
          message: 'This relationship already ends earlier. Add a new one to continue it.',
        });
      const ended = await tx.personnelRelationship.update({
        where: { id },
        data: { effectiveTo },
      });
      await this.audit.appendAudit(
        {
          actorId,
          action: 'PERSONNEL_RELATIONSHIP_ENDED',
          entityType: 'PersonnelRelationship',
          entityId: id,
          before: auditFields(current),
          after: auditFields(ended),
        },
        tx,
      );
      return ended;
    });
  }
}

function auditFields(relationship: PersonnelRelationship) {
  return {
    subjectPersonId: relationship.subjectPersonId,
    relatedPersonId: relationship.relatedPersonId,
    kind: relationship.kind,
    effectiveFrom: relationship.effectiveFrom.toISOString(),
    effectiveTo: relationship.effectiveTo?.toISOString() ?? null,
  };
}
