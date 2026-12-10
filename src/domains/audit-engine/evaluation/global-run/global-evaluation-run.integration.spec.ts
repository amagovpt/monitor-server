import { getQueueToken } from '@nestjs/bullmq';
import { Test } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';
import { Queue } from 'bullmq';
import { GenericContainer, StartedTestContainer, Wait } from 'testcontainers';

import { QUEUE_NAMES } from 'src/core/queues/queues.config';
import { setupPostgres } from 'test/db/postgres-harness';
import {
  AMS,
  createEvaluation,
  createEvaluationContext,
  createPage,
  createQuarterClosure,
  MONITOR,
} from 'test/factories';
import {
  EvaluationsQuarterClosure,
  EvaluationsQuarterStatus,
  EvaluationsQuarterType,
} from '../entities/evaluations-quarter.entity';
import {
  PrivatePageExtractorProcessor,
  QuarterlyPageExtractorProcessor,
} from '../queue/processors/page-private.processor';
import { GlobalEvaluationRunService } from './global-evaluation-run.service';

const { PENDING, IN_PROGRESS, COMPLETED, FAILED } = EvaluationsQuarterStatus;

/** Real Postgres, Redis and BullMQ queues. The SSE publisher is mocked. */
describe('Global evaluation run', () => {
  const db = setupPostgres();
  const sse = { broadcastToGroups: jest.fn() };
  let redis: StartedTestContainer;
  let dispatch: Queue;
  let evaluation: Queue;

  beforeAll(async () => {
    redis = await new GenericContainer('redis:7-alpine')
      .withExposedPorts(6379)
      .withWaitStrategy(Wait.forLogMessage('Ready to accept connections'))
      .start();
    const connection = { host: redis.getHost(), port: redis.getMappedPort(6379) };
    dispatch = new Queue(QUEUE_NAMES.QUARTERLY_PAGE_DISPATCH, { connection });
    evaluation = new Queue(QUEUE_NAMES.EVAL_QUARTERLY, { connection });
  }, 120_000);

  afterAll(async () => {
    await dispatch?.close();
    await evaluation?.close();
    await redis?.stop();
  });

  beforeEach(async () => {
    jest.resetAllMocks();
    await dispatch.obliterate({ force: true });
    await evaluation.obliterate({ force: true });
    await db.dataSource.query(
      'TRUNCATE websites, evaluations, quarterly_evaluations_closure RESTART IDENTITY CASCADE',
    );
  });

  const service = () =>
    new GlobalEvaluationRunService(db.dataSource, dispatch, evaluation, sse as never);
  const records = () =>
    db.dataSource.getRepository(EvaluationsQuarterClosure).find({ order: { id: 'ASC' } });
  const events = () => sse.broadcastToGroups.mock.calls.map(([name]) => name);
  const begin = async () => {
    const run = await service().open();
    await service().started(run, 3);
    return run;
  };

  it('records the run and tells the AMS users it started, once', async () => {
    const run = await service().open();
    expect(await records()).toMatchObject([{ type: 'EVALUATION', status: PENDING }]);

    await service().started(run, 3);
    // A second trigger while it runs uses the same record
    const again = await service().open();
    await service().started(again, 3);

    expect(again.id).toBe(run.id);
    expect(await records()).toMatchObject([{ status: IN_PROGRESS }]);
    expect(sse.broadcastToGroups.mock.calls).toEqual([
      [
        'global-evaluation:started',
        {
          event: 'global-evaluation:started',
          runId: run.id,
          quarter: run.quarter,
          websites: 3,
        },
        'AMS',
      ],
    ]);
  });

  it('does not confuse a quarter closure with a run', async () => {
    await createQuarterClosure(db.dataSource);

    await service().finishIfDone();
    const run = await service().open();

    expect(await records()).toMatchObject([
      { type: EvaluationsQuarterType.CLOSURE, status: PENDING },
      { type: EvaluationsQuarterType.EVALUATION, id: run.id },
    ]);
  });

  it('does not finish a run whose websites are not queued yet', async () => {
    await service().open();

    await service().finishIfDone();

    expect(await records()).toMatchObject([{ status: PENDING }]);
    expect(events()).toEqual([]);
  });

  it('keeps the error of a dispatch that failed', async () => {
    const run = await service().open();

    await service().failed(run, 'redis down');

    expect(await records()).toMatchObject([{ status: FAILED, errorMessage: 'redis down' }]);
  });

  it.each([
    ['a website waiting to be dispatched', () => dispatch.add('w', {})],
    ['a dispatch postponed', () => dispatch.add('w', {}, { delay: 60_000 })],
    ['a page waiting to be evaluated', () => evaluation.add('p', {})],
    ['a page waiting for a retry', () => evaluation.add('p', {}, { delay: 60_000 })],
  ])('goes on while there is %s', async (_case, enqueue) => {
    await begin();
    await enqueue();

    await service().finishIfDone();

    expect(await records()).toMatchObject([{ status: IN_PROGRESS }]);
    expect(events()).toEqual(['global-evaluation:started']);
  });

  it('finishes when the queues are empty, counting the pages evaluated, and says so once', async () => {
    const run = await begin();
    const evaluated = async (contextId: number, score: string | null, createdAt = new Date()) => {
      const { id: pageId } = await createPage(db.dataSource, {});
      const { id } = await createEvaluation(db.dataSource, {
        pageId,
        score: score as never,
        createdAt,
      });
      await createEvaluationContext(db.dataSource, { evaluationId: id, contextId });
    };
    await evaluated(AMS, '8.0', new Date(Date.now() + 1000));
    await evaluated(AMS, null, new Date(Date.now() + 1000)); // not completed
    await evaluated(AMS, '8.0', new Date('2025-01-01')); // before the run
    await evaluated(MONITOR, '8.0', new Date(Date.now() + 1000));

    // Two instances of the API checking at the same time
    await Promise.all([service().finishIfDone(), service().finishIfDone()]);
    await service().finishIfDone();

    expect(await records()).toMatchObject([
      { status: COMPLETED, evaluationsProcessed: 1, finishedAt: expect.any(Date) },
    ]);
    expect(events()).toEqual(['global-evaluation:started', 'global-evaluation:finished']);
    expect(sse.broadcastToGroups).toHaveBeenLastCalledWith(
      'global-evaluation:finished',
      expect.objectContaining({ runId: run.id, evaluatedPages: 1 }),
      'AMS',
    );
  });

  it('does not fail the run when the notification cannot be sent', async () => {
    sse.broadcastToGroups.mockRejectedValue(new Error('no redis'));

    await begin();

    expect(await records()).toMatchObject([{ status: IN_PROGRESS }]);
  });

  it('gives each dispatcher its own evaluation queue', async () => {
    const privateQueue = { name: 'private' };
    const quarterlyQueue = { name: 'quarterly' };
    const module = await Test.createTestingModule({
      providers: [
        PrivatePageExtractorProcessor,
        QuarterlyPageExtractorProcessor,
        { provide: getQueueToken(QUEUE_NAMES.EVAL_PRIVATE), useValue: privateQueue },
        { provide: getQueueToken(QUEUE_NAMES.EVAL_QUARTERLY), useValue: quarterlyQueue },
        { provide: getDataSourceToken(), useValue: {} },
      ],
    }).compile();

    const queueOf = (type: unknown) =>
      (module.get(type as never) as unknown as { privatePageEval: unknown }).privatePageEval;
    expect(queueOf(PrivatePageExtractorProcessor)).toBe(privateQueue);
    expect(queueOf(QuarterlyPageExtractorProcessor)).toBe(quarterlyQueue);
  });
});
