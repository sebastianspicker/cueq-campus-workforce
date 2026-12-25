/** Global lifecycle template, task-group, and automation configuration. */
import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  ActivateLifecycleTemplateSchema,
  CreateLifecycleAutomationSchema,
  CreateLifecycleTemplateSchema,
  CreateTaskGroupSchema,
  CursorQuerySchema,
  LifecycleDefinitionSchema,
  UpdateLifecycleAutomationSchema,
  UpdateTaskGroupMembersSchema,
} from '@cueq/contracts';
import { Prisma, type LifecycleTemplate } from '@cueq/database';
import { PrismaService } from '../../persistence/prisma.service.js';
import { cursorPage, cursorWhere } from '../../persistence/queries/cursor-page.js';
import { parseRequest } from '../../platform/http/validation/zod-validation.pipe.js';
import { lockPersonWrites } from '../../platform/transactions/transaction-lock.helper.js';
import { AuditHelper } from '../audit/public.js';
import { CapabilityHelper, personNames } from '../people/public.js';
import { assertResponsibleTargetsExist } from './lifecycle-responsibility.js';
import { responsibleNames } from './responsible-names.js';

type CapabilityClient = Pick<
  Prisma.TransactionClient,
  'capabilityGrant' | 'defaultCapability' | 'person'
>;

function templateDto(template: {
  id: string;
  code: string;
  version: number;
  title: string;
  kind: string;
  status: string;
  definition: Prisma.JsonValue;
  activatedAt: Date | null;
  createdAt: Date;
}) {
  return {
    ...template,
    definition: LifecycleDefinitionSchema.parse(template.definition),
    activatedAt: template.activatedAt?.toISOString() ?? null,
    createdAt: template.createdAt.toISOString(),
  };
}

function groupDto(group: {
  id: string;
  name: string;
  createdAt: Date;
  members: Array<{ personId: string }>;
}) {
  return {
    id: group.id,
    name: group.name,
    personIds: group.members.map((member) => member.personId),
    createdAt: group.createdAt.toISOString(),
  };
}

function automationDto(rule: {
  id: string;
  name: string;
  templateId: string;
  organizationUnitId: string;
  trigger: string;
  triggerDate: Date | null;
  offsetDays: number;
  conditions: Prisma.JsonValue;
  enabled: boolean;
  lastFailureCode: string | null;
  lastFailedAt: Date | null;
  authorizedById: string;
  createdAt: Date;
}) {
  return {
    ...rule,
    triggerDate: rule.triggerDate?.toISOString().slice(0, 10) ?? null,
    lastFailedAt: rule.lastFailedAt?.toISOString() ?? null,
    createdAt: rule.createdAt.toISOString(),
  };
}

@Injectable()
export class LifecycleConfigurationService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(CapabilityHelper) private readonly capabilities: CapabilityHelper,
    @Inject(AuditHelper) private readonly audit: AuditHelper,
  ) {}

  private assertGlobalManage(actorId: string, tx: CapabilityClient = this.prisma) {
    return this.capabilities.assert(actorId, 'lifecycle.manage', {}, tx);
  }

  async templates(actorId: string, query: unknown) {
    await this.assertGlobalManage(actorId);
    const input = parseRequest(CursorQuerySchema, query);
    const rows = await this.prisma.lifecycleTemplate.findMany({
      where: cursorWhere('createdAt', input.cursor),
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: input.limit + 1,
    });
    const page = cursorPage(rows, input.limit, 'createdAt', (row) => row.createdAt, templateDto);
    const tasks = page.items.flatMap((template) => template.definition.tasks);
    const ids = (kind: 'PERSON' | 'GROUP') =>
      tasks.filter((task) => task.responsibleKind === kind).map((task) => task.responsibleId);
    const names = await responsibleNames(this.prisma, ids('PERSON'), ids('GROUP'));
    return {
      ...page,
      items: page.items.map((template) => ({
        ...template,
        responsibleNames: Object.fromEntries(
          template.definition.tasks.flatMap((task) => {
            const name = names.get(task.responsibleId ?? '');
            return name === undefined ? [] : [[task.responsibleId ?? '', name]];
          }),
        ),
      })),
    };
  }

  async createTemplate(actorId: string, payload: unknown) {
    const input = parseRequest(CreateLifecycleTemplateSchema, payload);
    return this.prisma.$transaction(async (tx) => {
      await this.assertGlobalManage(actorId, tx);
      const template = await tx.lifecycleTemplate.create({
        data: { ...input, definition: input.definition as Prisma.InputJsonValue },
      });
      await this.audit.appendAudit(
        {
          actorId,
          action: 'LIFECYCLE_TEMPLATE_CREATED',
          entityType: 'LifecycleTemplate',
          entityId: template.id,
          after: { code: template.code, version: template.version, status: template.status },
        },
        tx,
      );
      return templateDto(template);
    });
  }

  async editTemplate(actorId: string, templateId: string, payload: unknown) {
    const input = parseRequest(CreateLifecycleTemplateSchema, payload);
    return this.prisma.$transaction(async (tx) => {
      await this.assertGlobalManage(actorId, tx);
      const current = await this.lockTemplate(tx, templateId);
      if (current.status !== 'DRAFT') {
        throw new ConflictException('Only draft lifecycle templates can be edited.');
      }
      if (current.code !== input.code || current.version !== input.version) {
        throw new ConflictException('Template code and version are immutable.');
      }
      const updated = await tx.lifecycleTemplate.update({
        where: { id: templateId },
        data: {
          title: input.title,
          kind: input.kind,
          definition: input.definition as Prisma.InputJsonValue,
        },
      });
      await this.audit.appendAudit(
        {
          actorId,
          action: 'LIFECYCLE_TEMPLATE_UPDATED',
          entityType: 'LifecycleTemplate',
          entityId: templateId,
          before: { title: current.title, kind: current.kind },
          after: { title: updated.title, kind: updated.kind },
        },
        tx,
      );
      return templateDto(updated);
    });
  }

  async activateTemplate(actorId: string, templateId: string, payload: unknown) {
    const { retireOlderVersions } = parseRequest(ActivateLifecycleTemplateSchema, payload ?? {});
    return this.prisma.$transaction(async (tx) => {
      await this.assertGlobalManage(actorId, tx);
      const current = await this.lockTemplate(tx, templateId);
      if (current.status === 'RETIRED') {
        throw new ConflictException('Only draft lifecycle templates can be activated.');
      }
      const active =
        current.status === 'ACTIVE' ? current : await this.writeActivation(tx, actorId, current);
      if (retireOlderVersions) {
        const older = await tx.lifecycleTemplate.findMany({
          where: { code: active.code, version: { lt: active.version }, status: 'ACTIVE' },
        });
        for (const template of older) await this.writeRetirement(tx, actorId, template);
      }
      return templateDto(active);
    });
  }

  /** Running checklists keep their snapshot; only new ones can no longer be started. */
  async retireTemplate(actorId: string, templateId: string) {
    return this.prisma.$transaction(async (tx) => {
      await this.assertGlobalManage(actorId, tx);
      const current = await this.lockTemplate(tx, templateId);
      if (current.status === 'RETIRED') return templateDto(current);
      if (current.status !== 'ACTIVE') {
        throw new ConflictException('Only active lifecycle templates can be retired.');
      }
      return templateDto(await this.writeRetirement(tx, actorId, current));
    });
  }

  private async lockTemplate(tx: Prisma.TransactionClient, templateId: string) {
    await tx.$queryRaw(Prisma.sql`
      SELECT id FROM lifecycle_templates WHERE id = ${templateId} FOR UPDATE
    `);
    const template = await tx.lifecycleTemplate.findUnique({ where: { id: templateId } });
    if (!template) throw new NotFoundException('Lifecycle template not found.');
    return template;
  }

  private async writeActivation(
    tx: Prisma.TransactionClient,
    actorId: string,
    template: LifecycleTemplate,
  ) {
    await assertResponsibleTargetsExist(
      tx,
      LifecycleDefinitionSchema.parse(template.definition).tasks,
    );
    const activatedAt = new Date();
    const updated = await tx.lifecycleTemplate.update({
      where: { id: template.id },
      data: { status: 'ACTIVE', activatedAt },
    });
    await this.audit.appendAudit(
      {
        actorId,
        action: 'LIFECYCLE_TEMPLATE_ACTIVATED',
        entityType: 'LifecycleTemplate',
        entityId: template.id,
        after: { activatedAt: activatedAt.toISOString() },
      },
      tx,
    );
    return updated;
  }

  private async writeRetirement(
    tx: Prisma.TransactionClient,
    actorId: string,
    template: LifecycleTemplate,
  ) {
    const updated = await tx.lifecycleTemplate.update({
      where: { id: template.id },
      data: { status: 'RETIRED' },
    });
    const rules = await tx.lifecycleAutomationRule.findMany({
      where: { templateId: template.id, enabled: true },
      select: { id: true },
    });
    const disabledRuleIds = rules.map((rule) => rule.id);
    await tx.lifecycleAutomationRule.updateMany({
      where: { id: { in: disabledRuleIds } },
      data: { enabled: false },
    });
    await this.audit.appendAudit(
      {
        actorId,
        action: 'LIFECYCLE_TEMPLATE_RETIRED',
        entityType: 'LifecycleTemplate',
        entityId: template.id,
        before: { status: template.status },
        after: { status: 'RETIRED', disabledRuleIds },
      },
      tx,
    );
    return updated;
  }

  async groups(actorId: string, query: unknown) {
    await this.assertGlobalManage(actorId);
    const input = parseRequest(CursorQuerySchema, query);
    const rows = await this.prisma.taskGroup.findMany({
      where: cursorWhere('createdAt', input.cursor),
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: input.limit + 1,
      include: { members: { take: 101, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] } },
    });
    if (rows.some((row) => row.members.length > 100)) {
      throw new ConflictException('Task group exceeds the supported member limit.');
    }
    const page = cursorPage(rows, input.limit, 'createdAt', (row) => row.createdAt, groupDto);
    const names = await personNames(
      this.prisma,
      page.items.flatMap((group) => group.personIds),
    );
    return {
      ...page,
      items: page.items.map((group) => ({
        ...group,
        personNames: group.personIds.map((id) => names.get(id) ?? ''),
      })),
    };
  }

  async createGroup(actorId: string, payload: unknown) {
    const input = parseRequest(CreateTaskGroupSchema, payload);
    const personIds = [...new Set(input.personIds)];
    return this.prisma.$transaction(async (tx) => {
      await this.assertGlobalManage(actorId, tx);
      await lockPersonWrites(tx, personIds);
      const people = await tx.person.count({ where: { id: { in: personIds } } });
      if (people !== personIds.length) throw new NotFoundException('Task group person not found.');
      const group = await tx.taskGroup.create({
        data: {
          name: input.name,
          members: { create: personIds.map((personId) => ({ personId })) },
        },
        include: { members: true },
      });
      await this.audit.appendAudit(
        {
          actorId,
          action: 'TASK_GROUP_CREATED',
          entityType: 'TaskGroup',
          entityId: group.id,
          after: { memberCount: personIds.length },
        },
        tx,
      );
      return groupDto(group);
    });
  }

  /** Open tasks belong to the group, so they pass to its new members at once. */
  async updateGroupMembers(actorId: string, groupId: string, payload: unknown) {
    const input = parseRequest(UpdateTaskGroupMembersSchema, payload);
    return this.prisma.$transaction(async (tx) => {
      await this.assertGlobalManage(actorId, tx);
      await lockPersonWrites(tx, input.addPersonIds);
      await tx.$queryRaw(Prisma.sql`SELECT id FROM task_groups WHERE id = ${groupId} FOR UPDATE`);
      const include = {
        members: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
      } satisfies Prisma.TaskGroupInclude;
      const current = await tx.taskGroup.findUnique({ where: { id: groupId }, include });
      if (!current) throw new NotFoundException('Task group not found.');
      const members = new Set(current.members.map((member) => member.personId));
      const added = [...new Set(input.addPersonIds)].filter((id) => !members.has(id));
      const removed = [...new Set(input.removePersonIds)].filter((id) => members.has(id));
      const size = members.size + added.length - removed.length;
      if (size < 1 || size > 100)
        throw new ConflictException({
          code: 'TASK_GROUP_SIZE',
          message: 'A task group needs at least one and at most 100 members.',
        });
      const people = await tx.person.count({ where: { id: { in: added } } });
      if (people !== added.length) throw new NotFoundException('Task group person not found.');
      if (removed.length)
        await tx.taskGroupMember.deleteMany({ where: { groupId, personId: { in: removed } } });
      if (added.length)
        await tx.taskGroupMember.createMany({
          data: added.map((personId) => ({ groupId, personId })),
        });
      if (added.length || removed.length)
        await this.audit.appendAudit(
          {
            actorId,
            action: 'TASK_GROUP_MEMBERS_CHANGED',
            entityType: 'TaskGroup',
            entityId: groupId,
            after: { added, removed, memberCount: size },
          },
          tx,
        );
      return groupDto(await tx.taskGroup.findUniqueOrThrow({ where: { id: groupId }, include }));
    });
  }

  async automations(actorId: string, query: unknown) {
    await this.assertGlobalManage(actorId);
    const input = parseRequest(CursorQuerySchema, query);
    const rows = await this.prisma.lifecycleAutomationRule.findMany({
      where: cursorWhere('createdAt', input.cursor),
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: input.limit + 1,
    });
    const page = cursorPage(rows, input.limit, 'createdAt', (row) => row.createdAt, automationDto);
    if (!page.items.length) return page;
    const [templates, units] = await Promise.all([
      this.prisma.lifecycleTemplate.findMany({
        where: { id: { in: page.items.map((rule) => rule.templateId) } },
        select: { id: true, title: true, version: true },
      }),
      this.prisma.organizationUnit.findMany({
        where: { id: { in: page.items.map((rule) => rule.organizationUnitId) } },
        select: { id: true, name: true },
      }),
    ]);
    return {
      ...page,
      items: page.items.map((rule) => {
        const template = templates.find((entry) => entry.id === rule.templateId);
        return {
          ...rule,
          templateTitle: template ? `${template.title} (${template.version})` : undefined,
          organizationUnitName: units.find((unit) => unit.id === rule.organizationUnitId)?.name,
        };
      }),
    };
  }

  async createAutomation(actorId: string, payload: unknown) {
    const input = parseRequest(CreateLifecycleAutomationSchema, payload);
    return this.prisma.$transaction(async (tx) => {
      await this.assertGlobalManage(actorId, tx);
      await this.assertActiveTemplate(tx, input.templateId);
      const rule = await tx.lifecycleAutomationRule.create({
        data: {
          ...input,
          triggerDate: input.triggerDate ? new Date(`${input.triggerDate}T00:00:00.000Z`) : null,
          conditions: input.conditions as Prisma.InputJsonValue,
          enabled: true,
          authorizedById: actorId,
        },
      });
      await this.audit.appendAudit(
        {
          actorId,
          action: 'LIFECYCLE_AUTOMATION_CREATED',
          entityType: 'LifecycleAutomationRule',
          entityId: rule.id,
          after: { templateId: rule.templateId, trigger: rule.trigger, enabled: true },
        },
        tx,
      );
      return automationDto(rule);
    });
  }

  /** Enabling is an authorization: the rule acts with the rights of whoever enabled it last. */
  async updateAutomation(actorId: string, ruleId: string, payload: unknown) {
    const { enabled } = parseRequest(UpdateLifecycleAutomationSchema, payload);
    return this.prisma.$transaction(async (tx) => {
      await this.assertGlobalManage(actorId, tx);
      const current = await tx.lifecycleAutomationRule.findUnique({ where: { id: ruleId } });
      if (!current) throw new NotFoundException('Lifecycle automation rule not found.');
      if (enabled) await this.assertActiveTemplate(tx, current.templateId);
      const rule = await tx.lifecycleAutomationRule.update({
        where: { id: ruleId },
        data: enabled
          ? { enabled, authorizedById: actorId, lastFailureCode: null, lastFailedAt: null }
          : { enabled },
      });
      await this.audit.appendAudit(
        {
          actorId,
          action: enabled ? 'LIFECYCLE_AUTOMATION_ENABLED' : 'LIFECYCLE_AUTOMATION_DISABLED',
          entityType: 'LifecycleAutomationRule',
          entityId: ruleId,
          before: { enabled: current.enabled, authorizedById: current.authorizedById },
          after: { enabled: rule.enabled, authorizedById: rule.authorizedById },
        },
        tx,
      );
      return automationDto(rule);
    });
  }

  /** The row lock keeps a template from being retired while a rule is switched on for it. */
  private async assertActiveTemplate(tx: Prisma.TransactionClient, templateId: string) {
    const template = await this.lockTemplate(tx, templateId);
    if (template.status !== 'ACTIVE')
      throw new ConflictException({
        code: 'LIFECYCLE_TEMPLATE_INACTIVE',
        message: 'Automation needs an active template. Choose the current version.',
      });
  }
}
