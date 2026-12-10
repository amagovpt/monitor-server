import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Queue } from 'bullmq';
import { DataSource, FindOptionsWhere, LessThan, Repository } from 'typeorm';

import { QUEUE_NAMES } from '../queues/queues.config';
import { Outbox, OutboxStatus } from './outbox.entity';
import { OutboxRouter } from './outbox.router';

/** After this many resends the message goes to the dead letter queue. */
export const MAX_RESENDS = 5;
/** How long a message may be processing before it is looked at again. */
export const STALE_AFTER_MS = 5 * 60 * 1000;

/** Messages to look at: the new ones, and those processing for too long. */
function due(id?: string): FindOptionsWhere<Outbox>[] {
  const only = id ? { id } : {};
  return [
    { ...only, status: OutboxStatus.PENDING },
    {
      ...only,
      status: OutboxStatus.PROCESSING,
      startedAt: LessThan(new Date(Date.now() - STALE_AFTER_MS)),
    },
  ];
}

@Injectable()
export class OutboxRelayerService {
  private readonly logger = new Logger(OutboxRelayerService.name);

  constructor(
    @InjectRepository(Outbox)
    private readonly outboxRepository: Repository<Outbox>,
    private readonly outboxRouter: OutboxRouter,
    private readonly dataSource: DataSource,
    @InjectQueue(QUEUE_NAMES.OUTBOX_DLQ) private readonly deadLetterQueue: Queue,
  ) {}

  @Cron(CronExpression.EVERY_5_SECONDS)
  async processOutbox() {
    const events = await this.outboxRepository.find({
      where: due(),
      take: 50,
      order: { createdAt: 'ASC' },
    });

    for (const event of events) {
      await this.processSingleEvent(event.id);
    }
  }

  private async processSingleEvent(id: string) {
    try {
      await this.dataSource.transaction(async (manager) => {
        // Read again, locked: another instance may have handled it meanwhile
        const event = await manager.findOne(Outbox, {
          where: due(id),
          lock: { mode: 'pessimistic_write' },
        });
        if (!event) return;

        try {
          await this.send(event);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          this.logger.error(`Error dispatching outbox event ${id}: ${message}`);
          event.errorReason = message;
          // A resend is already counted
          if (event.status === OutboxStatus.PENDING) event.attempts += 1;
        }

        await manager.save(Outbox, event);
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Database error processing outbox event ${id}: ${message}`);
    }
  }

  private async send(event: Outbox): Promise<void> {
    const resending = event.status === OutboxStatus.PROCESSING;

    // Still waiting or running: not lost, so it does not count as a resend
    if (resending && (await this.outboxRouter.isQueued(event.eventType, event.id))) {
      event.startedAt = new Date();
      return;
    }

    if (event.attempts >= MAX_RESENDS) {
      await this.deadLetterQueue.add(
        event.eventType,
        {
          outboxId: event.id,
          payload: event.payload,
          attempts: event.attempts,
          error: event.errorReason,
        },
        { jobId: event.id },
      );
      event.status = OutboxStatus.FAILED;
      this.logger.error(`Outbox event ${event.id} moved to the dead letter queue`);
      return;
    }

    if (resending) event.attempts += 1;
    event.startedAt = new Date();
    await this.outboxRouter.routeAndDispatch(event.eventType, event.id, event.payload);
    event.status = OutboxStatus.PROCESSING;
  }
}
