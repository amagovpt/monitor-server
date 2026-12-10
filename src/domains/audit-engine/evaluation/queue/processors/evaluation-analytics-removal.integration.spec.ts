import { ClickHouseClient, createClient } from '@clickhouse/client';
import { readFileSync } from 'fs';
import { GenericContainer, StartedTestContainer, Wait } from 'testcontainers';

import { EvaluationRollbackWorker } from './evaluation-rollback.queue';
import { EvaluationRegistry } from '../../registry/evaluation.registry';
import { ACTION_REGISTRY } from '../../registry/registry.keys';

/** Removal of analytics data on a real ClickHouse, with the tables of the project schema. */
describe('Evaluation analytics removal (ClickHouse)', () => {
  let container: StartedTestContainer;
  let clickHouse: ClickHouseClient;

  const command = (query: string) => clickHouse.command({ query });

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

    // Only the columns of the dictionary that the queries read
    await command(
      'CREATE TABLE rules (rule_id String, wcag_level String) ENGINE = MergeTree ORDER BY rule_id',
    );
    await command(`INSERT INTO rules VALUES ('r1', 'A')`);
    await command(`CREATE DICTIONARY rules_dict (rule_id String, wcag_level String)
      PRIMARY KEY rule_id
      SOURCE(CLICKHOUSE(TABLE 'rules' DB 'accessibility' USER 'test' PASSWORD 'test'))
      LAYOUT(COMPLEX_KEY_HASHED()) LIFETIME(0)`);

    const schema = readFileSync('clickhouse/schemma/schemma.sql', 'utf8');
    for (const start of [
      'CREATE TABLE evaluations \\(',
      'CREATE TABLE evaluations_temp \\(',
      'CREATE TABLE accessibility\\.latest_page_evaluations \\(',
      'CREATE MATERIALIZED VIEW accessibility\\.mv_latest_page_evaluations\\s',
    ]) {
      const statement = schema.match(new RegExp(`${start}[^;]*;`))![0];
      await command(statement.slice(0, -1));
    }
  }, 180_000);

  afterAll(async () => {
    await clickHouse?.close();
    await container?.stop();
  });

  beforeEach(async () => {
    for (const table of ['evaluations', 'evaluations_temp', 'latest_page_evaluations']) {
      await command(`TRUNCATE TABLE ${table}`);
    }
  });

  const insert = (table: string, id: number, pageId: number, date: string) =>
    clickHouse.insert({
      table,
      values: [
        {
          evaluation_id: id,
          directories_ids: [],
          institution_id: 1,
          website_id: 1,
          page_id: pageId,
          evaluation_date: `${date} 10:00:00`,
          score: id,
          rule_id: 'r1',
          count: 2,
          rule_result: 'failed',
        },
      ],
      format: 'JSONEachRow',
    });

  const ids = async (table: string) => {
    const result = await clickHouse.query({
      query: `SELECT evaluation_id AS id FROM ${table} ORDER BY id`,
      format: 'JSONEachRow',
    });
    return (await result.json<{ id: number }>()).map((row) => row.id);
  };
  const latest = async () => {
    const result = await clickHouse.query({
      query: `SELECT page_id, evaluation_id, a_error_count, total_error_count
        FROM latest_page_evaluations FINAL ORDER BY page_id`,
      format: 'JSONEachRow',
    });
    return result.json();
  };

  const removeFrozen = (id: number, pageId: number) =>
    new EvaluationRegistry(clickHouse, { delete: jest.fn() } as never, {} as never).execute(
      ACTION_REGISTRY.EVALUATION_DELETE,
      {
        resourceType: 'evaluation',
        resourceId: id,
        action: ACTION_REGISTRY.EVALUATION_DELETE,
        websiteId: 1,
        pageId,
        evaluationDate: '',
        storageKeys: [],
        frozen: true,
      },
    );

  /** Page 10 has two closed quarters, 1 then 2, and page 11 has evaluation 3. */
  async function closedQuarters() {
    await insert('evaluations', 1, 10, '2025-03-01');
    await insert('evaluations', 2, 10, '2025-06-01');
    await insert('evaluations', 3, 11, '2025-06-01');
    await insert('evaluations_temp', 2, 10, '2025-06-01');
  }

  const row = (pageId: number, id: number) => ({
    page_id: pageId,
    evaluation_id: id,
    a_error_count: expect.anything(),
    total_error_count: expect.anything(),
  });

  it('removes a frozen evaluation and brings back the one before it', async () => {
    await closedQuarters();

    await removeFrozen(2, 10);

    expect(await ids('evaluations')).toEqual([1, 3]);
    expect(await ids('evaluations_temp')).toEqual([]);
    const rows = await latest();
    expect(rows).toEqual([row(10, 1), row(11, 3)]);
    // Counted as the materialized view counts them
    expect(rows[0]).toMatchObject({ a_error_count: 1 });
    expect(Number((rows[0] as { total_error_count: number }).total_error_count)).toBe(2);
  });

  it('keeps the latest when an older one is removed, and can be repeated', async () => {
    await closedQuarters();

    await removeFrozen(1, 10);
    await removeFrozen(1, 10);

    expect(await ids('evaluations')).toEqual([2, 3]);
    expect(await latest()).toEqual([row(10, 2), row(11, 3)]);
  });

  it('leaves no latest evaluation when the only one is removed', async () => {
    await closedQuarters();

    await removeFrozen(3, 11);

    expect(await latest()).toEqual([row(10, 2)]);
  });

  it('rolls back the metrics of a failed evaluation', async () => {
    await insert('evaluations_temp', 5, 10, '2025-06-01');
    await insert('evaluations_temp', 6, 11, '2025-06-01');
    const deadLetters = { add: jest.fn() };

    await new EvaluationRollbackWorker(deadLetters as never, clickHouse).process({
      data: { evaluationId: 5 },
      attemptsMade: 0,
    } as never);

    expect(await ids('evaluations_temp')).toEqual([6]);
    expect(deadLetters.add).not.toHaveBeenCalled();
  });
});
