import { ClickHouseClient, createClient } from '@clickhouse/client';
import { ConfigService } from '@nestjs/config';
import { readFileSync } from 'fs';
import { monitorEventLoopDelay } from 'perf_hooks';
import { GenericContainer, StartedTestContainer, Wait } from 'testcontainers';

import { Outbox } from 'src/core/outbox/outbox.entity';
import { OutboxService } from 'src/core/outbox/outbox.service';
import { setupPostgres } from 'test/db/postgres-harness';
import {
  AMS,
  createEvaluation,
  createEvaluationContext,
  createPage,
  createQuarterClosure,
  MONITOR,
} from 'test/factories';
import { QuarterClosureService } from './closure/quarter-closure.service';
import { Evaluation } from './entities/evaluation.entity';
import {
  EvaluationsQuarterClosure,
  EvaluationsQuarterStatus,
} from './entities/evaluations-quarter.entity';
import { EvaluationRepository } from './evaluation.repository';
import { EvaluationRegistry } from './registry/evaluation.registry';
import { ACTION_REGISTRY } from './registry/registry.keys';

/** Quarter closure on real Postgres and ClickHouse. S3 is mocked. */
describe('Quarter closure (Postgres + ClickHouse)', () => {
  const db = setupPostgres();
  let container: StartedTestContainer;
  let clickHouse: ClickHouseClient;

  beforeAll(async () => {
    container = await new GenericContainer('clickhouse/clickhouse-server:26.6')
      .withEnvironment({
        CLICKHOUSE_USER: 'test',
        CLICKHOUSE_PASSWORD: 'test',
        CLICKHOUSE_DB: 'accessibility',
      })
      .withExposedPorts(8123)
      .withWaitStrategy(Wait.forHttp('/ping', 8123))
      .start();
    clickHouse = createClient({
      url: `http://${container.getHost()}:${container.getMappedPort(8123)}`,
      username: 'test',
      password: 'test',
      database: 'accessibility',
    });
    // The two tables, as declared by the project schema
    const schema = readFileSync('clickhouse/schemma/schemma.sql', 'utf8');
    for (const table of ['evaluations', 'evaluations_temp']) {
      const statement = schema.match(new RegExp(`CREATE TABLE ${table} \\([^;]*;`))![0];
      await clickHouse.command({ query: statement.slice(0, -1) });
    }
  }, 180_000);

  afterAll(async () => {
    await clickHouse?.close();
    await container?.stop();
  });

  let closureId: number;

  beforeEach(async () => {
    await db.dataSource.query(
      'TRUNCATE websites, evaluations, outbox, quarterly_evaluations_closure RESTART IDENTITY CASCADE',
    );
    await clickHouse.command({ query: 'TRUNCATE TABLE evaluations' });
    await clickHouse.command({ query: 'TRUNCATE TABLE evaluations_temp' });
    // Created on the 1st of April (Lisbon is UTC+1): the cutoff is 2026-03-31T23:00Z
    closureId = (
      await createQuarterClosure(db.dataSource, { createdAt: new Date('2026-04-01T00:00:00Z') })
    ).id;
  });

  const repository = () =>
    new EvaluationRepository(
      db.dataSource.getRepository(Evaluation),
      { setContext() {} } as never,
      new ConfigService(),
      {} as never,
      new OutboxService(),
    );
  const service = () => new QuarterClosureService(db.dataSource, clickHouse, repository());
  const close = () => service().close(closureId);

  const newPage = async () => (await createPage(db.dataSource, {})).id;
  interface Options {
    contexts?: number[];
    frozenAt?: Date;
    analytics?: boolean;
  }
  const newEvaluation = async (
    pageId: number,
    date: string,
    { contexts = [AMS], frozenAt, analytics = true }: Options = {},
  ) => {
    const when = new Date(date);
    const { id } = await createEvaluation(db.dataSource, {
      pageId,
      createdAt: when,
      evaluationDate: when,
      frozenAt,
    });
    for (const contextId of contexts) {
      await createEvaluationContext(db.dataSource, { evaluationId: id, contextId });
    }
    if (analytics) {
      await clickHouse.insert({
        table: 'evaluations_temp',
        format: 'JSONEachRow',
        values: ['rule-a', 'rule-b'].map((rule_id) => ({
          evaluation_id: id,
          directories_ids: [],
          institution_id: 1,
          website_id: 1,
          page_id: pageId,
          evaluation_date: date.slice(0, 19).replace('T', ' '),
          score: 8,
          rule_id,
          count: 1,
          rule_result: 'failed',
        })),
      });
    }
    return id;
  };

  const rows = async <T>(query: string) =>
    (await clickHouse.query({ query, format: 'JSONEachRow' })).json<T>();
  /** Evaluation ids and number of rows */
  const inFinalTable = async () =>
    (
      await rows<{ id: number; n: string }>(
        'SELECT evaluation_id AS id, count() AS n FROM evaluations GROUP BY id ORDER BY id',
      )
    ).map((r) => [r.id, Number(r.n)]);
  const pendingInTemp = async () =>
    (
      await rows<{ id: number }>(
        `SELECT DISTINCT evaluation_id AS id FROM evaluations_temp FINAL
         WHERE is_deleted = 0 AND is_migrated = 0 ORDER BY id`,
      )
    ).map((r) => r.id);

  const evaluations = () => db.dataSource.getRepository(Evaluation).find({ order: { id: 'ASC' } });
  const ids = async () => (await evaluations()).map((e) => e.id);
  const frozen = async () => (await evaluations()).filter((e) => e.frozenAt).map((e) => e.id);
  const closure = () =>
    db.dataSource.getRepository(EvaluationsQuarterClosure).findOneByOrFail({ id: closureId });
  const removalEvents = async () =>
    (await db.dataSource.getRepository(Outbox).find()).map((e) => e.payload.resourceId);

  it('freezes and migrates the latest of each page, and removes the older ones', async () => {
    const first = await newPage();
    const second = await newPage();
    const old = await newEvaluation(first, '2026-01-10T00:00:00Z');
    const latest = await newEvaluation(first, '2026-02-10T00:00:00Z');
    const only = await newEvaluation(second, '2026-01-01T00:00:00Z');

    await close();

    expect(await ids()).toEqual([latest, only]);
    expect(await frozen()).toEqual([latest, only]);
    expect(await inFinalTable()).toEqual([
      [latest, 2],
      [only, 2],
    ]);
    expect(await pendingInTemp()).toEqual([old]);
    expect(await removalEvents()).toEqual([old]);
    expect(await closure()).toMatchObject({
      status: EvaluationsQuarterStatus.COMPLETED,
      evaluationsProcessed: 2,
      finishedAt: expect.any(Date),
    });
  });

  it('does not touch anything from 00:00 (Lisbon) of the new quarter on', async () => {
    const page = await newPage();
    const before = await newEvaluation(page, '2026-03-31T22:59:59Z');
    const atMidnight = await newEvaluation(page, '2026-03-31T23:00:00Z');
    const later = await newEvaluation(page, '2026-05-01T00:00:00Z');

    await close();

    expect(await ids()).toEqual([before, atMidnight, later]);
    expect(await frozen()).toEqual([before]);
    expect(await pendingInTemp()).toEqual([atMidnight, later]);
  });

  it('leaves frozen evaluations and other contexts as they are', async () => {
    const page = await newPage();
    const alreadyFrozen = await newEvaluation(page, '2025-11-01T00:00:00Z', {
      frozenAt: new Date('2026-01-01T00:00:00Z'),
    });
    const monitorOld = await newEvaluation(page, '2026-01-01T00:00:00Z', { contexts: [MONITOR] });
    const shared = await newEvaluation(page, '2026-01-02T00:00:00Z', {
      contexts: [AMS, MONITOR],
    });
    const ams = await newEvaluation(page, '2026-02-01T00:00:00Z');
    const monitorNew = await newEvaluation(page, '2026-03-01T00:00:00Z', { contexts: [MONITOR] });

    await close();

    expect(await ids()).toEqual([alreadyFrozen, monitorOld, shared, ams, monitorNew]);
    expect(await frozen()).toEqual([alreadyFrozen, ams]);
    expect(await inFinalTable()).toEqual([[ams, 2]]);
  });

  it('can run again after a failure without duplicating data', async () => {
    const page = await newPage();
    const old = await newEvaluation(page, '2026-01-01T00:00:00Z');
    const latest = await newEvaluation(page, '2026-02-01T00:00:00Z');
    const failing = jest
      .spyOn(OutboxService.prototype, 'putInOutbox')
      .mockRejectedValueOnce(new Error('down'));

    await expect(close()).rejects.toThrow('down');
    failing.mockRestore();
    // Migrated, but nothing frozen or removed in Postgres
    expect(await ids()).toEqual([old, latest]);
    expect(await frozen()).toEqual([]);

    await close();
    await close();

    expect(await ids()).toEqual([latest]);
    expect(await inFinalTable()).toEqual([[latest, 2]]);
    expect(await closure()).toMatchObject({
      status: EvaluationsQuarterStatus.COMPLETED,
      evaluationsProcessed: 1,
    });
  });

  // A quarter's worth of ids and rows, each statement run once
  it('migrates tens of thousands of evaluations in one query', async () => {
    const total = 70_000;
    const { id: pageId } = await createPage(db.dataSource, {});
    await db.dataSource.query(
      `INSERT INTO pages (website_id, url, url_hash)
       SELECT website_id, url || '/' || n, 1000000000 + n FROM pages, generate_series(1, $2) n WHERE id = $1`,
      [pageId, total - 1],
    );
    await db.dataSource.query(
      `INSERT INTO evaluations (page_id, created_at, evaluation_date)
       SELECT id, '2026-02-01', '2026-02-01' FROM pages`,
    );
    await db.dataSource.query(
      `INSERT INTO evaluation_contexts (evaluation_id, context_id) SELECT id, $1 FROM evaluations`,
      [AMS],
    );
    await clickHouse.command({
      query: `INSERT INTO evaluations_temp (evaluation_id, page_id, evaluation_date, rule_id)
        SELECT e + 1, 1, toDateTime('2026-02-01 00:00:00'), concat('rule-', toString(r))
        FROM (SELECT number AS e FROM numbers(${total})) AS a
        CROSS JOIN (SELECT number AS r FROM numbers(5)) AS b`,
    });
    // Without statistics the Postgres planner takes minutes on freshly inserted rows
    await db.dataSource.query('ANALYZE');
    const commands = jest.spyOn(clickHouse, 'command');

    const delay = monitorEventLoopDelay({ resolution: 10 });
    delay.enable();
    const started = Date.now();
    await close();
    delay.disable();
    process.stdout.write(`PERF ${Date.now() - started}ms, max loop delay ${delay.max / 1e6}ms\n`);

    expect(commands).toHaveBeenCalledTimes(2);
    expect(await closure()).toMatchObject({
      status: EvaluationsQuarterStatus.COMPLETED,
      evaluationsProcessed: total,
    });
    const [count] = await rows<{ n: string }>('SELECT count() AS n FROM evaluations');
    expect(Number(count.n)).toBe(total * 5);
    commands.mockRestore();
  });

  it('is run by the registry, and the removal events clear the analytics data', async () => {
    const page = await newPage();
    await newEvaluation(page, '2026-01-01T00:00:00Z');
    const latest = await newEvaluation(page, '2026-02-01T00:00:00Z');
    const registry = new EvaluationRegistry(clickHouse, { delete: jest.fn() } as never, service());

    await registry.execute(ACTION_REGISTRY.EVALUATION_REPORT, {
      evaluationQuarterId: closureId,
    } as never);
    for (const event of await db.dataSource.getRepository(Outbox).find()) {
      await registry.execute(event.payload.action, event.payload as never);
    }

    expect(await frozen()).toEqual([latest]);
    expect(await pendingInTemp()).toEqual([]);
  });
});
