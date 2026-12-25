/** Bounded declarative lifecycle automation with deterministic idempotency keys. */
import { ConflictException, Inject, Injectable, Logger } from '@nestjs/common';
import type { OnApplicationBootstrap } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { z } from 'zod';
import { PrismaService } from '../../persistence/prisma.service.js';
import { cursorWhere } from '../../persistence/queries/cursor-page.js';
import { AssignmentHelper } from '../people/public.js';
import { addLifecycleDays, lifecycleDateString, lifecycleToday } from './lifecycle-date.js';
import { lifecycleFailureCode } from './lifecycle-failure.js';
import { LifecycleInstanceService } from './lifecycle-instance.service.js';

const AUTOMATION_BATCH_SIZE = 100;
const ConditionsSchema = z.object({
  employmentGroupId: z.string().cuid().optional(),
  sourceSystem: z.string().max(100).optional(),
  scope: z.enum(['PERSON', 'APPOINTMENT']).default('PERSON'),
  maxGapDays: z.number().int().default(31),
});
type Conditions = z.infer<typeof ConditionsSchema>;

type AutomationRule = {
  id: string;
  templateId: string;
  organizationUnitId: string;
  trigger: string;
  triggerDate: Date | null;
  offsetDays: number;
  conditions: unknown;
  enabled: boolean;
  lastFailureCode: string | null;
  authorizedById: string;
  createdAt: Date;
};
type Appointment = {
  id: string;
  personId: string;
  employmentStartDate: Date | null;
  employmentEndDate: Date | null;
};
type AutomationAssignment = Appointment & { sourceSystem: string; createdAt: Date };
type OtherAppointment = Appointment & {
  sourceSystem: string;
  terms: Array<{
    organizationUnitId: string;
    employmentGroupId: string | null;
    effectiveFrom: Date | null;
    effectiveTo: Date | null;
  }>;
};

function encodeCursor(row: { id: string; createdAt: Date }) {
  return Buffer.from(
    JSON.stringify({
      version: 1,
      field: 'createdAt',
      at: row.createdAt.toISOString(),
      id: row.id,
    }),
  ).toString('base64url');
}

function triggerBaseDate(
  rule: AutomationRule,
  assignment: Pick<Appointment, 'employmentStartDate' | 'employmentEndDate'>,
) {
  if (rule.trigger === 'APPOINTMENT_START') return assignment.employmentStartDate;
  if (rule.trigger === 'APPOINTMENT_END') return assignment.employmentEndDate;
  return rule.triggerDate;
}

/** Whether the rule would start a checklist for this appointment, by its term of that day. */
function ruleApplies(
  rule: AutomationRule,
  conditions: Conditions,
  baseDate: Date,
  appointment: OtherAppointment,
) {
  return (
    (!conditions.sourceSystem || appointment.sourceSystem === conditions.sourceSystem) &&
    appointment.terms.some(
      (term) =>
        (!term.effectiveFrom || term.effectiveFrom <= baseDate) &&
        (!term.effectiveTo || term.effectiveTo > baseDate) &&
        term.organizationUnitId === rule.organizationUnitId &&
        (!conditions.employmentGroupId || term.employmentGroupId === conditions.employmentGroupId),
    )
  );
}

/**
 * Joining and leaving concern the person: no onboarding when another appointment reached up to the
 * start, no offboarding when another one goes on after the end. Of several appointments the rule
 * applies to that start or end on the same day, only the one with the smallest id counts.
 */
function employmentContinues(
  rule: AutomationRule,
  conditions: Conditions,
  baseDate: Date,
  appointment: { id: string; personId: string },
  appointments: OtherAppointment[],
) {
  if (conditions.scope !== 'PERSON' || rule.trigger === 'DATE') return false;
  const gap = conditions.maxGapDays + 1;
  return appointments.some((other) => {
    if (other.personId !== appointment.personId || other.id === appointment.id) return false;
    const { employmentStartDate: start, employmentEndDate: end } = other;
    const sameDay = (date: Date) =>
      date.getTime() === baseDate.getTime() &&
      other.id < appointment.id &&
      ruleApplies(rule, conditions, baseDate, other);
    return rule.trigger === 'APPOINTMENT_START'
      ? (!start || start < baseDate || sameDay(start)) &&
          (!end || end >= addLifecycleDays(baseDate, -gap))
      : (!end || end > baseDate || sameDay(end)) &&
          (!start || start <= addLifecycleDays(baseDate, gap));
  });
}

function automationEventKey(
  rule: AutomationRule,
  assignment: AutomationAssignment,
  baseDate: Date,
) {
  return `automation:${rule.id}:${assignment.id}:${lifecycleDateString(baseDate)}`;
}

function isRetryableConflict(error: unknown): boolean {
  if (!(error instanceof ConflictException)) return false;
  return (error.getResponse() as { retryable?: boolean }).retryable === true;
}

@Injectable()
export class LifecycleAutomationWorker implements OnApplicationBootstrap {
  private readonly logger = new Logger(LifecycleAutomationWorker.name);
  private readonly assignmentCursors = new Map<string, string>();
  // Rules with a failure since their last complete pass over all appointments.
  private readonly failing = new Set<string>();
  private ruleCursor: string | undefined;
  private instanceCursor: string | undefined;
  private running = false;

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AssignmentHelper) private readonly assignments: AssignmentHelper,
    @Inject(LifecycleInstanceService) private readonly instances: LifecycleInstanceService,
  ) {}

  onApplicationBootstrap() {
    void this.poll();
  }

  @Interval(30_000)
  async poll() {
    if (this.running) return;
    this.running = true;
    try {
      await this.runOnce();
    } catch (error) {
      this.logger.warn(
        `Lifecycle automation scan paused (${lifecycleFailureCode(error)}) and will retry.`,
      );
    } finally {
      this.running = false;
    }
  }

  async runOnce() {
    await this.cancelSuperseded();
    const rules = await this.prisma.lifecycleAutomationRule.findMany({
      where: { enabled: true, ...cursorWhere('createdAt', this.ruleCursor) },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: AUTOMATION_BATCH_SIZE + 1,
    });
    for (const rule of rules.slice(0, AUTOMATION_BATCH_SIZE)) {
      // One broken rule must not keep the rules behind it from running.
      try {
        await this.scanRule(rule);
      } catch (error) {
        await this.recordFailure(rule, error);
      }
    }
    const last = rules.at(Math.min(AUTOMATION_BATCH_SIZE, rules.length) - 1);
    this.ruleCursor = rules.length > AUTOMATION_BATCH_SIZE && last ? encodeCursor(last) : undefined;
  }

  /**
   * Ends checklists whose date moved, and offboarding for somebody who stays after all. A rule that
   * is switched off would start no replacement, so its checklists stay when only the date moved.
   */
  private async cancelSuperseded() {
    const rows = await this.prisma.lifecycleInstance.findMany({
      where: {
        status: 'ACTIVE',
        eventKey: { startsWith: 'automation:' },
        ...(this.instanceCursor ? { id: { gt: this.instanceCursor } } : {}),
      },
      orderBy: { id: 'asc' },
      take: AUTOMATION_BATCH_SIZE,
      select: {
        id: true,
        eventKey: true,
        baseDate: true,
        personId: true,
        assignment: {
          select: { id: true, employmentStartDate: true, employmentEndDate: true },
        },
      },
    });
    this.instanceCursor = rows.length === AUTOMATION_BATCH_SIZE ? rows.at(-1)?.id : undefined;
    if (!rows.length) return;
    const ruleId = (eventKey: string) => eventKey.split(':')[1] ?? '';
    const [rules, appointments] = await Promise.all([
      this.prisma.lifecycleAutomationRule.findMany({
        where: { id: { in: [...new Set(rows.map((row) => ruleId(row.eventKey)))] } },
      }),
      this.appointmentsOf(rows.map((row) => row.personId)),
    ]);
    const ruleById = new Map(rules.map((rule) => [rule.id, rule]));
    for (const { id, eventKey, baseDate, personId, assignment } of rows) {
      const rule = ruleById.get(ruleId(eventKey));
      if (!rule) continue;
      try {
        const current = triggerBaseDate(rule, assignment);
        const moved = current?.getTime() !== baseDate.getTime();
        const stays =
          rule.trigger === 'APPOINTMENT_END' &&
          (!current ||
            employmentContinues(
              rule,
              ConditionsSchema.parse(rule.conditions),
              baseDate,
              { id: assignment.id, personId },
              appointments,
            ));
        if ((moved && rule.enabled) || stays)
          await this.instances.cancelSuperseded(rule.authorizedById, id);
      } catch (error) {
        await this.recordFailure(rule, error, assignment.id);
      }
    }
  }

  private appointmentsOf(personIds: string[]): Promise<OtherAppointment[]> {
    return this.prisma.employmentAssignment.findMany({
      where: { personId: { in: [...new Set(personIds)] } },
      select: {
        id: true,
        personId: true,
        employmentStartDate: true,
        employmentEndDate: true,
        sourceSystem: true,
        terms: {
          select: {
            organizationUnitId: true,
            employmentGroupId: true,
            effectiveFrom: true,
            effectiveTo: true,
          },
        },
      },
    });
  }

  /** HR sees the reason on the rule; the log names the appointment for whoever runs the server. */
  private async recordFailure(rule: AutomationRule, error: unknown, assignmentId?: string) {
    const code = lifecycleFailureCode(error);
    this.logger.warn(
      `Lifecycle rule ${rule.id} failed for appointment ${assignmentId ?? '-'} (${code}) and will retry.`,
    );
    // A lock held by the other API process is no fault of the rule.
    if (isRetryableConflict(error)) return;
    const alreadyRecorded = this.failing.has(rule.id) && rule.lastFailureCode === code;
    this.failing.add(rule.id);
    if (alreadyRecorded) return;
    rule.lastFailureCode = code;
    await this.prisma.lifecycleAutomationRule.update({
      where: { id: rule.id },
      data: { lastFailureCode: code, lastFailedAt: new Date() },
    });
  }

  private async scanRule(rule: AutomationRule) {
    const conditions = ConditionsSchema.parse(rule.conditions);
    const today = lifecycleToday();
    const createdDate = lifecycleToday(rule.createdAt);
    const earliestBase = addLifecycleDays(createdDate, -rule.offsetDays);
    const latestBase = addLifecycleDays(today, -rule.offsetDays);
    if (rule.trigger === 'DATE') {
      const dueDate = rule.triggerDate ? addLifecycleDays(rule.triggerDate, rule.offsetDays) : null;
      if (!dueDate || dueDate < createdDate || dueDate > today) return;
    }
    const candidates = await this.candidates(rule, conditions, earliestBase, latestBase);
    const page = candidates.slice(0, AUTOMATION_BATCH_SIZE);
    // The key embeds the base date, so a changed date re-activates while an unchanged one is skipped.
    const keys = page.flatMap((assignment) => {
      const baseDate = triggerBaseDate(rule, assignment);
      return baseDate ? [automationEventKey(rule, assignment, baseDate)] : [];
    });
    const existing = new Set(
      keys.length
        ? (
            await this.prisma.lifecycleInstance.findMany({
              where: { templateId: rule.templateId, eventKey: { in: keys } },
              select: { eventKey: true },
            })
          ).map((instance) => instance.eventKey)
        : [],
    );
    const appointments =
      page.length && conditions.scope === 'PERSON' && rule.trigger !== 'DATE'
        ? await this.appointmentsOf(page.map((assignment) => assignment.personId))
        : [];
    for (const assignment of page) {
      const baseDate = triggerBaseDate(rule, assignment);
      if (!baseDate || existing.has(automationEventKey(rule, assignment, baseDate))) continue;
      if (employmentContinues(rule, conditions, baseDate, assignment, appointments)) continue;
      await this.activateCandidate(rule, assignment, conditions, createdDate, today);
    }
    await this.finishPage(rule, candidates);
  }

  private async candidates(
    rule: AutomationRule,
    conditions: Conditions,
    earliestBase: Date,
    latestBase: Date,
  ): Promise<AutomationAssignment[]> {
    return this.prisma.employmentAssignment.findMany({
      where: {
        ...cursorWhere('createdAt', this.assignmentCursors.get(rule.id)),
        ...(conditions.sourceSystem ? { sourceSystem: conditions.sourceSystem } : {}),
        ...this.triggerWhere(rule, earliestBase, latestBase),
        terms: {
          some: {
            organizationUnitId: rule.organizationUnitId,
            ...(conditions.employmentGroupId
              ? { employmentGroupId: conditions.employmentGroupId }
              : {}),
          },
        },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: AUTOMATION_BATCH_SIZE + 1,
      select: {
        id: true,
        personId: true,
        sourceSystem: true,
        employmentStartDate: true,
        employmentEndDate: true,
        createdAt: true,
      },
    });
  }

  /** After the last page the rule starts over; a pass without a failure clears the last one. */
  private async finishPage(rule: AutomationRule, candidates: AutomationAssignment[]) {
    const last = candidates.at(AUTOMATION_BATCH_SIZE - 1);
    if (candidates.length > AUTOMATION_BATCH_SIZE && last) {
      this.assignmentCursors.set(rule.id, encodeCursor(last));
      return;
    }
    this.assignmentCursors.delete(rule.id);
    if (!this.failing.delete(rule.id) && rule.lastFailureCode)
      await this.prisma.lifecycleAutomationRule.update({
        where: { id: rule.id },
        data: { lastFailureCode: null, lastFailedAt: null },
      });
  }

  private triggerWhere(rule: AutomationRule, earliestBase: Date, latestBase: Date) {
    if (rule.trigger === 'APPOINTMENT_START') {
      return { employmentStartDate: { gte: earliestBase, lte: latestBase } };
    }
    if (rule.trigger === 'APPOINTMENT_END') {
      return { employmentEndDate: { gte: earliestBase, lte: latestBase } };
    }
    const baseDate = rule.triggerDate;
    return baseDate
      ? {
          AND: [
            { OR: [{ employmentStartDate: null }, { employmentStartDate: { lte: baseDate } }] },
            { OR: [{ employmentEndDate: null }, { employmentEndDate: { gte: baseDate } }] },
          ],
        }
      : { id: '__invalid_date_rule__' };
  }

  private async activateCandidate(
    rule: AutomationRule,
    assignment: AutomationAssignment,
    conditions: Conditions,
    createdDate: Date,
    today: Date,
  ) {
    const baseDate = triggerBaseDate(rule, assignment);
    if (!baseDate) return;
    const dueDate = addLifecycleDays(baseDate, rule.offsetDays);
    if (dueDate < createdDate || dueDate > today) return;
    const baseDateText = lifecycleDateString(baseDate);
    try {
      const employment = await this.assignments.resolveInterval(
        assignment.personId,
        baseDate,
        addLifecycleDays(baseDate, 1),
        assignment.id,
      );
      if (
        employment.organizationUnitId !== rule.organizationUnitId ||
        (conditions.employmentGroupId &&
          employment.term.employmentGroupId !== conditions.employmentGroupId)
      ) {
        return;
      }
      await this.instances.activate(
        rule.authorizedById,
        {
          templateId: rule.templateId,
          personId: assignment.personId,
          assignmentId: assignment.id,
          eventKey: automationEventKey(rule, assignment, baseDate),
          baseDate: baseDateText,
        },
        { automationRuleId: rule.id },
      );
    } catch (error) {
      await this.recordFailure(rule, error, assignment.id);
    }
  }
}
