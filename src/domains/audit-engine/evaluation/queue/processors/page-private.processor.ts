import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { DelayedError, Job, Queue } from 'bullmq';
import { InjectQueue } from '@nestjs/bullmq';

import { Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { PageStatus } from '../../../../inventory/page/page-contexts.entity';
import { QUEUE_NAMES } from 'src/core/queues/queues.config';
import { EvaluationJobData } from '../../types';
import { notBeingEvaluated, notStartedSince, withoutLiveJob } from '../running-pages';
import { isCancelled, withdraw } from '../../cancellation/cancellation';
import { PageDispatchJobSchema } from './job.schemas';

export interface WebsiteExtractorJobData {
  contextId: number;
  websiteId: number;
  /** Absent in the quarterly evaluation, which no user triggers */
  userId?: number;
  lastPageId?: number;
}

/** Queues the AMS pages of a website for evaluation. Each subclass binds the two queues. */
export abstract class AmsPageExtractor extends WorkerHost {
  private readonly logger = new Logger(this.constructor.name);
  private static readonly CHUNK_SIZE = 500;
  private static readonly MAX_WAITING_PAGES_LIMIT = 2000;

  protected constructor(
    private readonly privatePageEval: Queue<EvaluationJobData>,
    private readonly dataSource: DataSource,
  ) {
    super();
  }

  async process(job: Job<WebsiteExtractorJobData>): Promise<void> {
    PageDispatchJobSchema.parse(job.data);

    const { contextId, websiteId } = job.data;
    this.logger.log(`A extrair páginas para Website ID: ${websiteId} (Context ID: ${contextId})`);

    let lastPageId = job.data.lastPageId ?? 0;
    let totalDispatched = 0;

    while (true) {
      if (await isCancelled(this.privatePageEval, job)) break;
      await this.throttleIfQueueBusy(job);
      const pages: Array<{
        page_id: number;
        url: string;
        website_id: number;
        institution_id: number;
        directories_ids: number[];
        page_status: PageStatus;
        selected_at: Date;
      }> = await this.dataSource.query(
        `
        SELECT pc.page_id, p.url,p.website_id, w.institution_id , w.directories_ids, pc.page_status, NOW() AS selected_at
        FROM page_contexts_ams pc
        INNER JOIN pages p ON p.id = pc.page_id
	    	INNER JOIN v_institution_websites w ON w.website_id = p.website_id
        WHERE pc.context_id = $1
          AND p.website_id = $2
          AND p.deleted_at IS NULL
          AND p.archived_at IS NULL
          AND pc.page_id > $3
          AND pc.page_status <> $4::page_status_enum
          AND ${notBeingEvaluated('pc.')}
        ORDER BY pc.page_id ASC
        LIMIT $5;
        
        `,
        [contextId, websiteId, lastPageId, PageStatus.QUEUED, AmsPageExtractor.CHUNK_SIZE],
      );

      if (pages.length === 0) {
        break;
      }

      const pageIds = pages.map((p) => p.page_id);
      const free = await withoutLiveJob(this.privatePageEval, contextId, pages);
      if (free.length === 0) {
        lastPageId = pageIds[pageIds.length - 1];
        continue;
      }

      const bulkJobs = free.map((pages) => ({
        name: 'evaluate-page',
        data: {
          contextId,
          websiteId,
          pageId: pages.page_id,
          userId: job.data.userId,
          url: pages.url,
          institutionId: pages.institution_id,
          directoryIds: pages.directories_ids,
        },
        opts: {
          jobId: `ctx-${contextId}-page-${pages.page_id}`,
          removeOnComplete: true,
          removeOnFail: true,
          attempts: 3,
          backoff: {
            type: 'exponential',
            delay: 2000,
          },
        },
      }));

      const enqueuedJobs = await this.privatePageEval.addBulk(bulkJobs);

      const successfullyEnqueuedPageIds = enqueuedJobs
        .filter((job) => job && job.data?.pageId)
        .map((job) => job.data.pageId);

      if (successfullyEnqueuedPageIds.length > 0) {
        await this.dataSource.query(
          `
            UPDATE page_contexts_ams
            SET page_status = $1
            WHERE page_id = ANY($2::int[])
              -- A worker may have started, or even finished, meanwhile
              AND ${notStartedSince('$3')};
            `,
          [PageStatus.QUEUED, successfullyEnqueuedPageIds, pages[0].selected_at],
        );

        totalDispatched += successfullyEnqueuedPageIds.length;
        lastPageId = pageIds[pageIds.length - 1];
        await job.updateData({
          ...job.data,
          lastPageId,
        });
        await job.updateProgress({ totalDispatched, lastPageId });
      }

      // Cancelled while this chunk was being queued: it goes too
      if (await isCancelled(this.privatePageEval, job)) {
        await withdraw(
          this.dataSource,
          this.privatePageEval,
          contextId,
          successfullyEnqueuedPageIds,
        );
        break;
      }

      this.logger.log(
        `Concluído dispatch do Website ${websiteId}: ${totalDispatched} páginas enviadas para fila.`,
      );
    }
    return;
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job<WebsiteExtractorJobData> | undefined, error: Error): void {
    this.logger.error(
      `Page extraction of website ${job?.data.websiteId} failed (attempt ${job?.attemptsMade}): ${error.message}`,
    );
  }

  private async throttleIfQueueBusy(job: Job<WebsiteExtractorJobData>): Promise<void> {
    const pendingCount = await this.privatePageEval.getJobCountByTypes('waiting', 'delayed');

    if (pendingCount >= AmsPageExtractor.MAX_WAITING_PAGES_LIMIT) {
      await job.moveToDelayed(Date.now() + 60000, job.token);

      throw new DelayedError();
    }
  }
}

@Processor(QUEUE_NAMES.PRIVATE_PAGE_DISPATCH, { concurrency: 1 })
export class PrivatePageExtractorProcessor extends AmsPageExtractor {
  constructor(
    @InjectQueue(QUEUE_NAMES.EVAL_PRIVATE) evaluationQueue: Queue<EvaluationJobData>,
    @InjectDataSource() dataSource: DataSource,
  ) {
    super(evaluationQueue, dataSource);
  }
}

/** Of the global evaluation: its pages go to a queue of their own. */
@Processor(QUEUE_NAMES.QUARTERLY_PAGE_DISPATCH, { concurrency: 1 })
export class QuarterlyPageExtractorProcessor extends AmsPageExtractor {
  constructor(
    @InjectQueue(QUEUE_NAMES.EVAL_QUARTERLY) evaluationQueue: Queue<EvaluationJobData>,
    @InjectDataSource() dataSource: DataSource,
  ) {
    super(evaluationQueue, dataSource);
  }
}
