/** Persists transactional domain events for deferred, at-least-once delivery. */
import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@cueq/database';
import { OutboxStatus } from '@cueq/database';
import type { DomainEventType } from '@cueq/contracts';
import { PrismaService } from '../../persistence/prisma.service.js';

type EventOutboxWriteClient = Pick<PrismaService, 'domainEventOutbox'>;

type DomainEventInput = {
  eventType: DomainEventType;
  aggregateType: string;
  aggregateId: string;
  payload: Record<string, unknown>;
};

function outboxRow(event: DomainEventInput) {
  return {
    eventType: event.eventType,
    aggregateType: event.aggregateType,
    aggregateId: event.aggregateId,
    payload: event.payload as Prisma.InputJsonValue,
    status: OutboxStatus.PENDING,
    attempts: 0,
  };
}

/**
 * Persists domain events in the caller's database transaction for later, at-least-once delivery.
 * It intentionally does not perform network I/O on the mutation path.
 */
@Injectable()
export class EventOutboxHelper {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async enqueueDomainEvent(event: DomainEventInput, db: EventOutboxWriteClient = this.prisma) {
    return db.domainEventOutbox.create({ data: outboxRow(event) });
  }

  /** One statement for the events of a bulk write. */
  async enqueueDomainEvents(events: DomainEventInput[], db: EventOutboxWriteClient) {
    if (events.length > 0) {
      await db.domainEventOutbox.createMany({ data: events.map(outboxRow) });
    }
  }
}
