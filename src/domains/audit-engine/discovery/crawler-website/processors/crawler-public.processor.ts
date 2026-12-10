import { InjectQueue, OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { CrawlerStatus, CrawlerWebsite } from '../entities/crawler-website.entity';
import { QUEUE_NAMES } from '@core/queues/queues.config';
import { Job, Queue } from 'bullmq';
import { SsePublisherService } from '@core/sse/sse-publisher.service';
import {
  CrawlerJobData,
  CrawlerStarted,
  CrawlerProgress,
  CrawlerFailed,
  CrawlerCompleted,
  CrawlerDrained,
} from '../types/events';
import { CrawlWebsiteHandler } from '../handlers/crawl-websites.handler';
import { CrawlerJobSchema } from './job.schemas';

@Processor(QUEUE_NAMES.CRAWL_PUBLIC, {
  concurrency: 1,
})
export class CrawlPublicWorker extends WorkerHost {
  private readonly logger = new Logger(CrawlPublicWorker.name);

  constructor(
    private readonly crawlWebsiteHandler: CrawlWebsiteHandler,
    @InjectQueue(QUEUE_NAMES.CRAWL_PUBLIC_DLQ)
    private readonly dlqQueue: Queue,
    @InjectRepository(CrawlerWebsite)
    private readonly crawlerWebsiteRepository: Repository<CrawlerWebsite>,

    private readonly SsePublisherService: SsePublisherService,
  ) {
    super();
  }

  async process(job: Job<CrawlerJobData, void, string>): Promise<void> {
    if (!job?.data) {
      throw new Error(`Job ${job?.id} processado sem payload de dados (job.data é undefined).`);
    }

    CrawlerJobSchema.parse(job.data);

    await this.crawlerWebsiteRepository.update(
      { id: job.data.crawlerId },
      { status: CrawlerStatus.PROCESSING, startedAt: new Date() },
    );

    await this.crawlWebsiteHandler.execute({
      id: job.data.crawlerId,
      baseUrl: job.data.baseUrl,
    });
  }

  // MyMonitor users only hear about their own work: these events never go to the MONITOR group
  @OnWorkerEvent('active')
  onActive(job: Job<CrawlerJobData>) {
    if (!job?.data) return;

    const { websiteId, baseUrl, userId, crawlerId } = job.data;

    const event: CrawlerStarted = {
      event: 'crawler:started',
      crawlerId,
      websiteId,
      baseUrl,
      userId,
    };

    return userId
      ? this.SsePublisherService.notifyUser(userId, 'crawler:started', event)
      : Promise.resolve();
  }

  @OnWorkerEvent('progress')
  onProgress(job: Job<CrawlerJobData>, progress: number | object) {
    if (!job?.data) return;

    const { websiteId, baseUrl, userId, crawlerId } = job.data;

    const event: CrawlerProgress = {
      event: 'crawler:progress',
      crawlerId,
      websiteId,
      baseUrl,
      userId,
      progress,
    };

    return userId
      ? this.SsePublisherService.notifyUser(userId, 'crawler:progress', event)
      : Promise.resolve();
  }

  @OnWorkerEvent('failed')
  async onFailed(job: Job<CrawlerJobData>, error: Error) {
    if (!job?.data) return;

    // Only set when the queue will not run the job again. Counting attempts is not enough:
    // a job that stalls too often is failed before using them all.
    if (!job.finishedOn) return;

    try {
      await this.crawlerWebsiteRepository.update(
        { id: job.data.crawlerId },
        { status: CrawlerStatus.FAILED },
      );
      await this.dlqQueue.add('failed-job', {
        ...job.data,
        lastError: error.message,
        failedAt: new Date().toISOString(),
      });
    } catch (err: unknown) {
      this.logger.error(
        `Could not record the failure of job ${job.id}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    const { websiteId, baseUrl, userId, crawlerId } = job.data;

    const event: CrawlerFailed = {
      event: 'crawler:failed',
      crawlerId,
      websiteId,
      baseUrl,
      userId,
      failedReason: error.message,
    };

    if (userId) await this.SsePublisherService.notifyUser(userId, 'crawler:failed', event);
  }

  @OnWorkerEvent('completed')
  async onCompleted(job: Job<CrawlerJobData>, result: void) {
    if (!job?.data) return;

    const { websiteId, baseUrl, userId, crawlerId } = job.data;

    const event: CrawlerCompleted = {
      event: 'crawler:completed',
      crawlerId,
      websiteId,
      baseUrl,
      userId,
    };
    if (userId) {
      await this.SsePublisherService.notifyUser(userId, 'crawler:completed', event);
    }
  }

  @OnWorkerEvent('drained')
  onDrained() {
    const event: CrawlerDrained = {
      event: 'crawler:drained',
    };

    this.SsePublisherService.broadcastToGroups('crawler:drained', event, 'MONITOR');
  }
}
