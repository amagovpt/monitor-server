import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import { Queue } from 'bullmq';
import { DataSource, In } from 'typeorm';

import { QUEUE_NAMES } from 'src/core/queues/queues.config';
import { SsePublisherService } from 'src/core/sse/sse-publisher.service';
import { ContextEnum, getContextIdByCode } from 'src/domains/inventory/context/context.enum';
import {
  EvaluationsQuarterClosure,
  EvaluationsQuarterStatus,
  EvaluationsQuarterType,
} from '../entities/evaluations-quarter.entity';

/** Everything that still has work to do, including jobs waiting for a retry. */
const UNFINISHED = ['waiting', 'active', 'delayed', 'prioritized', 'waiting-children'] as const;

const { PENDING, IN_PROGRESS, COMPLETED, FAILED } = EvaluationsQuarterStatus;
const type = EvaluationsQuarterType.EVALUATION;

/**
 * Follows the global AMS evaluation: one record while it runs, and an event to the AMS
 * users when it starts and when its queues are empty. There are no events per page.
 */
@Injectable()
export class GlobalEvaluationRunService {
  private readonly logger = new Logger(GlobalEvaluationRunService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @InjectQueue(QUEUE_NAMES.QUARTERLY_PAGE_DISPATCH) private readonly dispatchQueue: Queue,
    @InjectQueue(QUEUE_NAMES.EVAL_QUARTERLY) private readonly evaluationQueue: Queue,
    private readonly sse: SsePublisherService,
  ) {}

  private get runs() {
    return this.dataSource.getRepository(EvaluationsQuarterClosure);
  }

  /** The run under way, or a new one. */
  async open(): Promise<EvaluationsQuarterClosure> {
    const current = await this.runs.findOne({
      where: { type, status: In([PENDING, IN_PROGRESS]) },
      order: { id: 'DESC' },
    });
    return (
      current ??
      this.runs.save(
        this.runs.create({ type, quarter: currentQuarter(new Date()), evaluationsProcessed: 0 }),
      )
    );
  }

  /**
   * Called once the websites are queued: before that, empty queues do not mean it ended.
   * Does nothing for a run already under way.
   */
  async started(run: EvaluationsQuarterClosure, websites: number): Promise<void> {
    const { affected } = await this.runs.update(
      { id: run.id, status: PENDING },
      { status: IN_PROGRESS },
    );
    if (affected) {
      await this.notify('global-evaluation:started', {
        runId: run.id,
        quarter: run.quarter,
        websites,
      });
    }
  }

  async failed(run: EvaluationsQuarterClosure, message: string): Promise<void> {
    await this.runs.update(
      { id: run.id, status: PENDING },
      { status: FAILED, errorMessage: message.slice(0, 255), finishedAt: new Date() },
    );
  }

  /** A cancelled run is a failed one, with the reason saying so. */
  async cancel(): Promise<void> {
    await this.runs.update(
      { type, status: In([PENDING, IN_PROGRESS]) },
      { status: FAILED, errorMessage: 'cancelada', finishedAt: new Date() },
    );
  }

  @Cron(CronExpression.EVERY_5_MINUTES, { name: 'global-evaluation-finish' })
  async finishIfDone(): Promise<void> {
    const run = await this.runs.findOneBy({ type, status: IN_PROGRESS });
    if (!run) return;

    // In this order: pages are queued before the job of their website ends
    if (await this.dispatchQueue.getJobCountByTypes(...UNFINISHED)) return;
    if (await this.evaluationQueue.getJobCountByTypes(...UNFINISHED)) return;

    const evaluatedPages = await this.countEvaluatedPages(run.createdAt);
    const finishedAt = new Date();
    // Only the instance that changes the status sends the event
    const { affected } = await this.runs.update(
      { id: run.id, status: IN_PROGRESS },
      { status: COMPLETED, finishedAt, evaluationsProcessed: evaluatedPages },
    );
    if (affected) {
      await this.notify('global-evaluation:finished', {
        runId: run.id,
        quarter: run.quarter,
        evaluatedPages,
        startedAt: run.createdAt,
        finishedAt,
      });
    }
  }

  private async countEvaluatedPages(since: Date): Promise<number> {
    const [{ total }] = await this.dataSource.query(
      `
      SELECT COUNT(DISTINCT e.page_id)::int AS total
      FROM evaluations e
      INNER JOIN evaluation_contexts ec ON ec.evaluation_id = e.id
      WHERE ec.context_id = $1
        AND e.score IS NOT NULL
        AND e.created_at >= $2
      `,
      [getContextIdByCode(ContextEnum.AMS), since],
    );
    return total;
  }

  /** A notification that fails must not fail the evaluation. */
  private async notify(event: string, payload: object): Promise<void> {
    try {
      await this.sse.broadcastToGroups(event, { event, ...payload }, 'AMS');
    } catch (error) {
      this.logger.error(`Could not send ${event}: ${(error as Error).message}`);
    }
  }
}

function currentQuarter(date: Date): number {
  const month = Number(
    date.toLocaleString('en-US', { timeZone: 'Europe/Lisbon', month: 'numeric' }),
  );
  return Math.ceil(month / 3);
}
