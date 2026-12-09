import { Injectable, OnModuleInit } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { Queue } from 'bullmq';
import { getQueueToken } from '@nestjs/bullmq';
import { DEFAULT_JOB_OPTIONS, QUEUE_NAMES } from '../queues/queues.config';
import { ResourceRegistryHandlers } from 'src/domains/audit-engine/evaluation/queue/payload.types';
import { AuthRegistryHandlers } from '../authorization/queue/payload.types';

export type AllEventPayloads =
  | AuthRegistryHandlers[keyof AuthRegistryHandlers]
  | ResourceRegistryHandlers[keyof ResourceRegistryHandlers];

@Injectable()
export class OutboxRouter implements OnModuleInit {
  private readonly routes: Record<string, string> = {
    authorization: QUEUE_NAMES.AUTHORIZATION,
    evaluation: QUEUE_NAMES.EVALUATION_RESOURCE,
    'evaluation-upload': QUEUE_NAMES.EVAL_UPLOAD,
  };

  private readonly queueCache = new Map<string, Queue>();

  constructor(private readonly moduleRef: ModuleRef) {}

  onModuleInit() {}

  async routeAndDispatch(eventType: string, outboxId: string, payload: any): Promise<void> {
    // Set here, so that they hold whichever instance of the queue is resolved.
    // A failed job is not kept: its jobId must be free for the message to be sent again.
    await this.queueOf(eventType).add(
      eventType,
      {
        outboxId,
        payload,
      },
      {
        ...DEFAULT_JOB_OPTIONS,
        removeOnFail: true,
        jobId: outboxId,
      },
    );
  }

  /** Whether the job of the message is still waiting or running. A failed one is removed. */
  async isQueued(eventType: string, outboxId: string): Promise<boolean> {
    const job = await this.queueOf(eventType).getJob(outboxId);
    if (!job) return false;
    if (await job.isFailed()) {
      await job.remove();
      return false;
    }
    return true;
  }

  private queueOf(eventType: string): Queue {
    const queueName = this.routes[eventType];

    if (!queueName) {
      throw new Error(`No queue route defined for event type: ${eventType}`);
    }

    let queue = this.queueCache.get(queueName);

    if (!queue) {
      const queueToken = getQueueToken(queueName);
      queue = this.moduleRef.get<Queue>(queueToken, { strict: false });
      this.queueCache.set(queueName, queue);
    }

    return queue;
  }
}
