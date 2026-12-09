import { Injectable } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { JobType, Queue } from 'bullmq';
import { QUEUE_NAMES } from './queues.config';

export interface EvaluationQueueCounts {
  /** Not started yet, including those waiting to be retried. */
  waiting: number;
  active: number;
  /** Jobs in the dead letter queue. */
  errors: number;
}

export interface EvaluationMetrics {
  ams: EvaluationQueueCounts;
  monitor: EvaluationQueueCounts;
  quarterly: EvaluationQueueCounts;
}

const WAITING: JobType[] = ['waiting', 'delayed', 'prioritized'];

@Injectable()
export class QueueMetricsService {
  constructor(
    @InjectQueue(QUEUE_NAMES.EVAL_PRIVATE) private readonly amsQueue: Queue,
    @InjectQueue(QUEUE_NAMES.EVAL_PRIVATE_DLQ) private readonly amsDlq: Queue,
    @InjectQueue(QUEUE_NAMES.EVAL_PUBLIC) private readonly monitorQueue: Queue,
    @InjectQueue(QUEUE_NAMES.EVAL_PUBLIC_DLQ) private readonly monitorDlq: Queue,
    @InjectQueue(QUEUE_NAMES.EVAL_QUARTERLY) private readonly quarterlyQueue: Queue,
    @InjectQueue(QUEUE_NAMES.EVAL_QUARTERLY_DLQ) private readonly quarterlyDlq: Queue,
  ) {}

  async getEvaluationMetrics(): Promise<EvaluationMetrics> {
    const [ams, monitor, quarterly] = await Promise.all([
      this.count(this.amsQueue, this.amsDlq),
      this.count(this.monitorQueue, this.monitorDlq),
      this.count(this.quarterlyQueue, this.quarterlyDlq),
    ]);
    return { ams, monitor, quarterly };
  }

  private async count(queue: Queue, deadLetters: Queue): Promise<EvaluationQueueCounts> {
    const [jobs, dead] = await Promise.all([
      queue.getJobCounts('active', ...WAITING),
      // Every state: a dead letter that was consumed is completed, otherwise it is still waiting
      deadLetters.getJobCounts('active', 'completed', 'failed', ...WAITING),
    ]);
    const sum = (counts: Record<string, number>, states: JobType[]) =>
      states.reduce((total, state) => total + (counts[state] ?? 0), 0);

    return {
      waiting: sum(jobs, WAITING),
      active: jobs.active ?? 0,
      errors: Object.values(dead).reduce((total, count) => total + count, 0),
    };
  }
}
