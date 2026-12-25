/** Registers time terminals and switches them on and off; imports only accept registered ones. */
import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@cueq/database';
import {
  RegisterTerminalDeviceSchema,
  UpdateTerminalDeviceSchema,
  type TerminalDevice,
} from '@cueq/contracts';
import { PrismaService } from '../../persistence/prisma.service.js';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import { parseRequest } from '../../platform/http/validation/zod-validation.pipe.js';
import { AuditHelper } from '../audit/public.js';
import { PersonHelper } from '../people/public.js';

function toTerminalDevice(device: Prisma.TerminalDeviceGetPayload<object>): TerminalDevice {
  return {
    id: device.id,
    terminalId: device.terminalId,
    name: device.name,
    isActive: device.isActive,
    lastSeenAt: device.lastSeenAt?.toISOString() ?? null,
    lastErrorCount: device.lastErrorCount,
    createdAt: device.createdAt.toISOString(),
  };
}

@Injectable()
export class TerminalDevicesService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PersonHelper) private readonly personHelper: PersonHelper,
    @Inject(AuditHelper) private readonly auditHelper: AuditHelper,
  ) {}

  async list(): Promise<TerminalDevice[]> {
    const devices = await this.prisma.terminalDevice.findMany({ orderBy: { terminalId: 'asc' } });
    return devices.map(toTerminalDevice);
  }

  async register(user: AuthenticatedIdentity, payload: unknown): Promise<TerminalDevice> {
    const { terminalId, name } = parseRequest(RegisterTerminalDeviceSchema, payload);
    const actor = await this.personHelper.personForUser(user);
    return this.prisma.$transaction(async (tx) => {
      if (await tx.terminalDevice.findUnique({ where: { terminalId } })) {
        throw new ConflictException({
          code: 'TERMINAL_ALREADY_REGISTERED',
          message: 'A terminal with this id is already registered. Activate it instead.',
        });
      }
      const device = await tx.terminalDevice.create({
        data: { terminalId, name: name ?? terminalId },
      });
      await this.auditHelper.appendAudit(
        {
          actorId: actor.id,
          action: 'TERMINAL_REGISTERED',
          entityType: 'TerminalDevice',
          entityId: device.id,
          after: { terminalId, name: device.name, isActive: device.isActive },
        },
        tx,
      );
      return toTerminalDevice(device);
    });
  }

  async setActive(
    user: AuthenticatedIdentity,
    id: string,
    payload: unknown,
  ): Promise<TerminalDevice> {
    const { isActive } = parseRequest(UpdateTerminalDeviceSchema, payload);
    const actor = await this.personHelper.personForUser(user);
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.terminalDevice.findUnique({ where: { id } });
      if (!before) throw new NotFoundException('Terminal not found.');
      if (before.isActive === isActive) return toTerminalDevice(before);
      const device = await tx.terminalDevice.update({ where: { id }, data: { isActive } });
      await this.auditHelper.appendAudit(
        {
          actorId: actor.id,
          action: isActive ? 'TERMINAL_ACTIVATED' : 'TERMINAL_DEACTIVATED',
          entityType: 'TerminalDevice',
          entityId: id,
          before: { isActive: before.isActive },
          after: { terminalId: device.terminalId, isActive },
        },
        tx,
      );
      return toTerminalDevice(device);
    });
  }
}
