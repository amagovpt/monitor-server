import { ClickHouseClient } from '@clickhouse/client';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, IsNull, Raw } from 'typeorm';

import { CLICKHOUSE_CLIENT } from 'src/core/clickhouse/clickhouse.constants';
import { ContextEnum, getContextIdByCode } from 'src/domains/inventory/context/context.enum';
import { Evaluation } from '../entities/evaluation.entity';
import {
  EvaluationsQuarterClosure,
  EvaluationsQuarterStatus,
} from '../entities/evaluations-quarter.entity';
import { EvaluationRepository } from '../evaluation.repository';
import {
  IDS,
  MARK_AS_MIGRATED_QUERY,
  MIGRATE_EVALUATIONS_QUERY,
} from '../queries/quarter-closure.queries';

/** Parser limit, in bytes: room for millions of ids. The default is 256 KiB. */
const MAX_QUERY_SIZE = '100000000';

/**
 * Writes the ids in the query itself, which is sent in the request body:
 * `query_params` go in the URL, too small for a whole quarter.
 */
function withIds(template: string, ids: number[]) {
  if (!ids.every(Number.isInteger)) {
    throw new Error('Evaluation ids must be integers');
  }
  const query = template.replaceAll(IDS, ids.join(','));
  return { query, clickhouse_settings: { max_query_size: MAX_QUERY_SIZE } };
}

/** A single array parameter: `In` uses one per id, and Postgres accepts at most 65535. */
const anyOf = (ids: number[]) => Raw((column) => `${column} = ANY(:ids)`, { ids });

interface Candidate {
  id: number;
  page_id: number;
  website_id: number;
  /** The latest of its page: the one to keep */
  latest: boolean;
  /** Also belongs to a context other than AMS */
  shared: boolean;
}

/**
 * Closes a quarter: of the AMS evaluations not yet frozen and older than the start of
 * the quarter, the latest of each page is migrated to the final ClickHouse table and
 * frozen, and the others are removed. Evaluations of other contexts are not touched.
 * It can be run again after a failure.
 */
@Injectable()
export class QuarterClosureService {
  private readonly logger = new Logger(QuarterClosureService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLICKHOUSE_CLIENT) private readonly clickHouse: ClickHouseClient,
    private readonly evaluationRepository: EvaluationRepository,
  ) {}

  async close(closureId: number): Promise<void> {
    const closures = this.dataSource.getRepository(EvaluationsQuarterClosure);
    const closure = await closures.findOneByOrFail({ id: closureId });
    if (closure.status === EvaluationsQuarterStatus.COMPLETED) {
      return;
    }
    await closures.update(closureId, { status: EvaluationsQuarterStatus.IN_PROGRESS });

    try {
      await this.process(closure);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await closures.update(closureId, {
        status: EvaluationsQuarterStatus.FAILED,
        errorMessage: message.slice(0, 255),
      });
      throw error;
    }
  }

  private async process(closure: EvaluationsQuarterClosure): Promise<void> {
    const candidates = await this.findCandidates(closure.id);
    const latest = candidates.filter((c) => c.latest).map((c) => c.id);
    const obsolete = candidates.filter((c) => !c.latest && !c.shared);

    // Analytics data first: nothing is frozen or removed if this fails
    await this.migrate(latest);

    await this.dataSource.transaction(async (manager) => {
      if (latest.length > 0) {
        await manager.update(
          Evaluation,
          { id: anyOf(latest), frozenAt: IsNull() },
          { frozenAt: new Date() },
        );
      }
      await this.remove(manager, obsolete);
      await manager.update(EvaluationsQuarterClosure, closure.id, {
        evaluationsProcessed: latest.length,
        status: EvaluationsQuarterStatus.COMPLETED,
        finishedAt: new Date(),
      });
    });

    this.logger.log(`Closure ${closure.id}: ${latest.length} frozen, ${obsolete.length} removed`);
  }

  private findCandidates(closureId: number): Promise<Candidate[]> {
    // The cutoff is 00:00 (Lisbon) of the first day of the quarter the closure was created in.
    // GREATEST ignores NULL: an evaluation is only old if both of its dates are.
    return this.dataSource.query(
      `
      WITH cutoff AS (
        SELECT date_trunc('quarter', created_at AT TIME ZONE 'Europe/Lisbon')
                 AT TIME ZONE 'Europe/Lisbon' AS at
        FROM quarterly_evaluations_closure
        WHERE id = $1
      )
      SELECT
        e.id,
        e.page_id,
        p.website_id,
        row_number() OVER (
          PARTITION BY e.page_id
          ORDER BY GREATEST(e.created_at, e.evaluation_date) DESC, e.id DESC
        ) = 1 AS latest,
        EXISTS (
          SELECT 1 FROM evaluation_contexts other
          WHERE other.evaluation_id = e.id AND other.context_id <> $2
        ) AS shared
      FROM evaluations e
      INNER JOIN pages p ON p.id = e.page_id
      CROSS JOIN cutoff
      WHERE e.frozen_at IS NULL
        AND GREATEST(e.created_at, e.evaluation_date) < cutoff.at
        AND EXISTS (
          SELECT 1 FROM evaluation_contexts ams
          WHERE ams.evaluation_id = e.id AND ams.context_id = $2
        )
      `,
      [closureId, getContextIdByCode(ContextEnum.AMS)],
    );
  }

  /** One statement to copy them to the final table and one to mark them as migrated. */
  private async migrate(ids: number[]): Promise<void> {
    if (ids.length === 0) return;

    await this.clickHouse.command(withIds(MIGRATE_EVALUATIONS_QUERY, ids));
    await this.clickHouse.command(withIds(MARK_AS_MIGRATED_QUERY, ids));
  }

  private async remove(manager: DataSource['manager'], obsolete: Candidate[]): Promise<void> {
    if (obsolete.length === 0) return;

    const websiteOf = new Map(obsolete.map((c) => [c.id, c.website_id]));
    // Checked again: one may have been frozen in the meantime
    const evaluations = await manager.findBy(Evaluation, {
      id: anyOf([...websiteOf.keys()]),
      frozenAt: IsNull(),
    });
    for (const evaluation of evaluations) {
      await this.evaluationRepository.removeAndQueueCleanup(
        manager,
        evaluation,
        websiteOf.get(evaluation.id)!,
      );
    }
  }
}
