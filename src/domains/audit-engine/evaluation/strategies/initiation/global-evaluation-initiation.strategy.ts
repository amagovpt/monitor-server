import { Injectable, OnModuleInit, ForbiddenException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { EvaluationInitiator } from '../../contracts/evaluation-initiator.contract';
import { EvaluationTriggerType } from '../../dto/evaluation-trigger.dto';
import { EvaluationInitiatorRegistry } from '../../registries/evaluation-initiator.registry';
import { SecurityContext } from 'src/core/authorization/SecurityContext';
import { FgaService } from 'src/core/authorization/fga.service';
import { Queue } from 'bullmq';
import { InjectQueue } from '@nestjs/bullmq';
import { QUEUE_NAMES } from 'src/core/queues/queues.config';
import { GlobalEvaluationRunService } from '../../global-run/global-evaluation-run.service';
import { ContextEnum, getContextIdByCode } from 'src/domains/inventory/context/context.enum';

@Injectable()
export class GlobalEvaluationInitiationStrategy implements EvaluationInitiator, OnModuleInit {
  readonly triggerType = EvaluationTriggerType.GLOBAL;

  constructor(
    private readonly registry: EvaluationInitiatorRegistry,
    @InjectDataSource()
    private readonly dataSource: DataSource,
    private readonly openFgaService: FgaService,
    @InjectQueue(QUEUE_NAMES.QUARTERLY_PAGE_DISPATCH)
    private readonly pageProcessorQueue: Queue,
    private readonly runs: GlobalEvaluationRunService,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async initiate(securityContext: SecurityContext): Promise<void> {
    const userId = securityContext.user.id;
    const isAllowed = await this.openFgaService.check(
      `user:${userId}`,
      'can_manage_users',
      'role:ams',
    );
    if (!isAllowed) {
      throw new ForbiddenException('User is not allowed to trigger directory evaluations.');
    }
    await this.dispatchAmsEvaluation(userId);
  }

  /**
   * Queues the websites, not deleted, that have AMS pages to evaluate.
   * No permission check: `initiate` does it, and the quarterly cron has no user.
   */
  async dispatchAmsEvaluation(userId?: number): Promise<void> {
    const run = await this.runs.open();
    try {
      const websites = await this.queueWebsites(userId);
      await this.runs.started(run, websites);
    } catch (error) {
      await this.runs.failed(run, error instanceof Error ? error.message : String(error));
      throw error;
    }
  }

  private async queueWebsites(userId?: number): Promise<number> {
    const contextId = getContextIdByCode(ContextEnum.AMS);

    const websites = await this.dataSource.query<Array<{ id: number }>>(
      `
      SELECT w.id
      FROM websites w
      WHERE w.deleted_at IS NULL
        AND EXISTS (
          SELECT 1
          FROM pages p
          INNER JOIN page_contexts pc ON pc.page_id = p.id
          WHERE p.website_id = w.id
            AND pc.context_id = $1
            AND p.deleted_at IS NULL
            AND p.archived_at IS NULL
        )
      `,
      [contextId],
    );

    const bulkJobs = websites.map((website) => ({
      name: 'evaluate-page',
      data: {
        contextId,
        websiteId: website.id,
        userId,
      },
      opts: {
        jobId: `ctx-${contextId}-website-${website.id}`,
        removeOnComplete: true,
        removeOnFail: { age: 3600 },
        attempts: 3,
        backoff: {
          type: 'exponential',
          delay: 2000,
        },
      },
    }));

    const chunkSize = 500;
    for (let i = 0; i < bulkJobs.length; i += chunkSize) {
      const chunk = bulkJobs.slice(i, i + chunkSize);
      await this.pageProcessorQueue.addBulk(chunk);
    }
    return websites.length;
  }
}
