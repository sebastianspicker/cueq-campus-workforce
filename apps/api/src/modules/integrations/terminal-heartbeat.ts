import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@cueq/database';
import type { PrismaService } from '../../persistence/prisma.service.js';
import { assertIntegrationToken } from './credentials/integration-token.js';
import { parseRequest } from '../../platform/http/validation/zod-validation.pipe.js';
import { TerminalHeartbeatSchema, type TerminalHeartbeatInput } from './terminal-contracts.js';

const MAX_HEARTBEAT_FUTURE_MS = 5 * 60_000;
const HEARTBEAT_RETENTION_MS = 30 * 86_400_000;

/**
 * Records a heartbeat after the integration boundary has authenticated it. The row is its own
 * record, so there is no audit entry; rows of the same terminal go after 30 days.
 */
export async function recordTerminalHeartbeat(
  prisma: Pick<PrismaService, '$transaction'>,
  token: string | string[] | undefined,
  payload: unknown,
) {
  assertIntegrationToken(token, 'TERMINAL_GATEWAY_TOKEN', 'dev-terminal-token');
  const parsed = parseRequest(TerminalHeartbeatSchema, payload) as TerminalHeartbeatInput;
  const observedAt = new Date(parsed.observedAt);
  if (observedAt.getTime() > Date.now() + MAX_HEARTBEAT_FUTURE_MS) {
    throw new BadRequestException('Heartbeat observedAt must not be more than 5 minutes ahead.');
  }
  const heartbeat = await prisma.$transaction(async (tx) => {
    const device = await tx.terminalDevice.findUnique({
      where: { terminalId: parsed.terminalId },
    });
    if (!device?.isActive) {
      throw new NotFoundException('Active terminal device registration not found.');
    }
    // The condition keeps a delayed heartbeat from replacing a newer one, without a lock.
    await tx.terminalDevice.updateMany({
      where: { id: device.id, OR: [{ lastSeenAt: null }, { lastSeenAt: { lte: observedAt } }] },
      data: { lastSeenAt: observedAt, lastErrorCount: parsed.errorCount },
    });
    await tx.terminalHeartbeat.deleteMany({
      where: {
        terminalDeviceId: device.id,
        observedAt: { lt: new Date(Date.now() - HEARTBEAT_RETENTION_MS) },
      },
    });
    return tx.terminalHeartbeat.create({
      data: {
        terminalDeviceId: device.id,
        observedAt,
        bufferedRecords: parsed.bufferedRecords,
        errorCount: parsed.errorCount,
        details: (parsed.details ?? null) as Prisma.InputJsonValue,
      },
    });
  });
  return {
    id: heartbeat.id,
    terminalId: parsed.terminalId,
    observedAt: observedAt.toISOString(),
    bufferedRecords: heartbeat.bufferedRecords,
    errorCount: heartbeat.errorCount,
  };
}
