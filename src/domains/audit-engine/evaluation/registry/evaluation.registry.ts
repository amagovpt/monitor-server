import { Inject, Injectable } from '@nestjs/common';
import {
  ResourceRegistryHandlers,
  EvaluationPayload,
  EvaluationReportPayload,
} from '../queue/payload.types';
import { ACTION_REGISTRY } from './registry.keys';
import { CLICKHOUSE_CLIENT } from 'src/core/clickhouse/clickhouse.constants';
import { ClickHouseClient } from '@clickhouse/client';
import {
  EVALUATION_DELETE_QUERY,
  FROZEN_EVALUATION_DELETE_QUERIES,
} from '../queries/evaluation-delete.queries';
import { EvaluationStorage } from '../contracts/evaluation-storage.contract';
import { QuarterClosureService } from '../closure/quarter-closure.service';
import type { EvaluationIdentifier } from '../types';
@Injectable()
export class EvaluationRegistry {
  constructor(
    @Inject(CLICKHOUSE_CLIENT) private readonly clickHouseClient: ClickHouseClient,
    @Inject(EvaluationStorage)
    private readonly evaluationStore: EvaluationStorage,
    private readonly quarterClosure: QuarterClosureService,
  ) {}

  private readonly registry: {
    [ACTION_REGISTRY.EVALUATION_DELETE]: (payload: EvaluationPayload) => Promise<void>;
    [ACTION_REGISTRY.EVALUATION_REPORT]: (payload: EvaluationReportPayload) => Promise<void>;
  } = {
    [ACTION_REGISTRY.EVALUATION_DELETE]: async (payload: EvaluationPayload): Promise<void> => {
      // Delete storage s3 related to the evaluation
      const evaluationIdentifier: EvaluationIdentifier = {
        evaluationId: payload.resourceId,
        websiteId: payload.websiteId,
        pageId: payload.pageId,
        evaluationDate: payload.evaluationDate,
      };
      await this.evaluationStore.delete(evaluationIdentifier, payload.storageKeys);
      // delete from ClickHouse related to the evaluation
      if (payload.frozen) {
        const query_params = {
          evaluationId: payload.resourceId,
          websiteId: payload.websiteId,
          pageId: payload.pageId,
        };
        for (const query of FROZEN_EVALUATION_DELETE_QUERIES) {
          await this.clickHouseClient.command({ query, query_params });
        }
        return;
      }
      await this.clickHouseClient.command({
        query: EVALUATION_DELETE_QUERY,
        query_params: {
          evaluationId: payload.resourceId,
        },
      });
    },
    [ACTION_REGISTRY.EVALUATION_REPORT]: async (
      payload: EvaluationReportPayload,
    ): Promise<void> => {
      await this.quarterClosure.close(payload.evaluationQuarterId);
    },
  };

  async execute<K extends keyof ResourceRegistryHandlers>(
    type: K,
    payload: ResourceRegistryHandlers[K],
  ): Promise<void> {
    const handler = this.registry[type as keyof typeof this.registry] as
      ((payload: ResourceRegistryHandlers[K]) => Promise<void>) | undefined;
    if (!handler) throw new Error(`No handler for resource: ${type}`);
    await handler(payload);
  }
}
