import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { Job, Queue } from 'bullmq';
import { DataSource } from 'typeorm';

import { QUEUE_NAMES } from 'src/core/queues/queues.config';
import { ContextEnum, ContextMap } from 'src/domains/inventory/context/context.enum';
import { PageStatus } from 'src/domains/inventory/page/page-contexts.entity';
import { EvaluationTriggerType } from '../dto/request/evaluation-trigger.dto';
import { GlobalEvaluationRunService } from '../global-run/global-evaluation-run.service';
import { markCancelled, NOT_RUNNING, releaseQueuedPages, removeNeverStarted } from './cancellation';
import { CancelTargetsResponseDTO } from './dto/evaluation-cancel-targets.dto';

/** The same names as in GET /queues/metrics. */
export enum EvaluationQueueGroup {
  AMS = 'ams',
  MONITOR = 'monitor',
  QUARTERLY = 'quarterly',
}

@Injectable()
export class EvaluationCancellationService {
  private readonly logger = new Logger(EvaluationCancellationService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @InjectQueue(QUEUE_NAMES.EVAL_PRIVATE) private readonly amsQueue: Queue,
    @InjectQueue(QUEUE_NAMES.PRIVATE_PAGE_DISPATCH) private readonly amsDispatch: Queue,
    @InjectQueue(QUEUE_NAMES.EVAL_PUBLIC) private readonly monitorQueue: Queue,
    @InjectQueue(QUEUE_NAMES.PUBLIC_PAGE_DISPATCH) private readonly monitorDispatch: Queue,
    @InjectQueue(QUEUE_NAMES.EVAL_QUARTERLY) private readonly quarterlyQueue: Queue,
    @InjectQueue(QUEUE_NAMES.QUARTERLY_PAGE_DISPATCH) private readonly quarterlyDispatch: Queue,
    private readonly globalRuns: GlobalEvaluationRunService,
  ) {}

  /**
   * Cancels every evaluation of the group that has not started. Running ones, and those
   * waiting for a retry, finish normally. Safe to repeat.
   */
  async cancel(group: EvaluationQueueGroup, userId: number): Promise<{ cancelled: number }> {
    const { queue, dispatch, context, contextQueues } = this.target(group);

    await markCancelled(queue);
    // Before emptying the queues, or the run could be seen as completed
    if (group === EvaluationQueueGroup.QUARTERLY) await this.globalRuns.cancel();

    // Websites whose pages were not distributed yet
    const websites = await dispatch.getJobs(NOT_RUNNING);
    await Promise.all(websites.map((job) => job?.remove().catch(() => undefined)));

    const cancelled = await removeNeverStarted(await queue.getJobs(NOT_RUNNING));
    await releaseQueuedPages(this.dataSource, ContextMap[context], contextQueues);

    this.logger.warn(`User ${userId} cancelled ${cancelled} evaluations of the ${group} queue`);
    return { cancelled };
  }

  /**
   * Cancels the evaluations of some targets that have not started: the website jobs, and the
   * jobs of their pages. A job that a worker already took is left to finish, and is counted.
   * Safe to repeat.
   */
  async cancelTargets(
    group: EvaluationQueueGroup,
    type: EvaluationTriggerType,
    targetIds: number[],
    userId: number,
  ): Promise<CancelTargetsResponseDTO> {
    const { queue, dispatch, context, contextQueues } = this.target(group);
    const contextId = ContextMap[context];
    const ids = [...new Set(targetIds)];

    const websiteIds = type === EvaluationTriggerType.PAGE ? [] : await this.websitesOf(type, ids);
    const pageIds =
      type === EvaluationTriggerType.PAGE ? ids : await this.queuedPagesOf(contextId, websiteIds);

    const websiteJobs = await Promise.all(
      websiteIds.map((id) => dispatch.getJob(`ctx-${contextId}-website-${id}`)),
    );
    const pageJobs = await Promise.all(
      pageIds.map((id) => queue.getJob(`ctx-${contextId}-page-${id}`)),
    );
    const websites = websiteJobs.filter((job): job is Job => !!job);
    const pages = pageJobs.filter((job): job is Job => !!job);

    const removedWebsites = await removeNeverStarted(websites);
    const removedPages = await removeNeverStarted(pages);
    await releaseQueuedPages(this.dataSource, contextId, contextQueues, pageIds);

    this.logger.warn(
      `User ${userId} cancelled ${type} ${ids.join(',')} of the ${group} queue: ` +
        `${removedWebsites} websites, ${removedPages} pages`,
    );
    return {
      websites: removedWebsites,
      pages: removedPages,
      running: websites.length - removedWebsites + pages.length - removedPages,
    };
  }

  /** The websites of the targets, chosen as the initiators of each type choose them. */
  private async websitesOf(type: EvaluationTriggerType, ids: number[]): Promise<number[]> {
    switch (type) {
      case EvaluationTriggerType.DIRECTORY: {
        const rows = await this.dataSource.query<{ website_ids: number[] }[]>(
          'SELECT website_ids FROM v_directory_websites WHERE id = ANY($1::int[])',
          [ids],
        );
        // A website can belong to more than one of the directories
        return [...new Set(rows.flatMap((row) => row.website_ids))];
      }
      case EvaluationTriggerType.INSTITUTION: {
        const rows = await this.dataSource.query<{ id: number }[]>(
          'SELECT id FROM websites WHERE deleted_at IS NULL AND institution_id = ANY($1::int[])',
          [ids],
        );
        return rows.map((row) => row.id);
      }
      case EvaluationTriggerType.TAGS: {
        const rows = await this.dataSource.query<{ id: number }[]>(
          `SELECT DISTINCT w.id FROM websites w
           INNER JOIN website_tags wt ON wt.website_id = w.id
           WHERE w.deleted_at IS NULL AND wt.tag_id = ANY($1::int[])`,
          [ids],
        );
        return rows.map((row) => row.id);
      }
      default:
        return ids;
    }
  }

  /** The pages of those websites that are waiting for a worker. */
  private async queuedPagesOf(contextId: number, websiteIds: number[]): Promise<number[]> {
    const rows = await this.dataSource.query<{ page_id: number }[]>(
      `SELECT pc.page_id FROM page_contexts pc
       INNER JOIN pages p ON p.id = pc.page_id
       WHERE pc.context_id = $1 AND pc.page_status = $2 AND p.website_id = ANY($3::int[])`,
      [contextId, PageStatus.QUEUED, websiteIds],
    );
    return rows.map((row) => row.page_id);
  }

  private target(group: EvaluationQueueGroup) {
    // The AMS pages are evaluated by two queues
    const ams = {
      context: ContextEnum.AMS,
      contextQueues: [this.amsQueue, this.quarterlyQueue],
    };
    return {
      [EvaluationQueueGroup.AMS]: { ...ams, queue: this.amsQueue, dispatch: this.amsDispatch },
      [EvaluationQueueGroup.QUARTERLY]: {
        ...ams,
        queue: this.quarterlyQueue,
        dispatch: this.quarterlyDispatch,
      },
      [EvaluationQueueGroup.MONITOR]: {
        context: ContextEnum.MONITOR,
        contextQueues: [this.monitorQueue],
        queue: this.monitorQueue,
        dispatch: this.monitorDispatch,
      },
    }[group];
  }
}
