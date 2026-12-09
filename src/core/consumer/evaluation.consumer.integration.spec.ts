import { ClickHouseClient, createClient } from '@clickhouse/client';
import { Logger } from '@nestjs/common';
import { readFileSync } from 'fs';
import Redis from 'ioredis';
import { GenericContainer, StartedTestContainer, Wait } from 'testcontainers';
import { REDIS_GROUPS, REDIS_STREAMS } from 'src/redis/types';

import { EvaluationConsumer } from './evaluation.consumer';

const STREAM = REDIS_STREAMS.ANALYTICS_EVALUATION_BUFFER;
const GROUP = REDIS_GROUPS.ANALYTICS_EVALUATION_GROUP;
const DEAD = `${STREAM}:dead`;

const row = (pageId: number, change: object = {}) => ({
  evaluation_id: pageId,
  directories_ids: [1],
  institution_id: 1,
  website_id: 1,
  page_id: pageId,
  evaluation_date: '2026-12-01 10:00:00',
  score: 5,
  rule_id: 'r1',
  count: 1,
  rule_result: 'failed',
  ...change,
});

/** The consumer of the evaluation stream, on a real Redis and ClickHouse. */
describe('EvaluationConsumer', () => {
  let containers: StartedTestContainer[];
  let redis: Redis;
  let clickHouse: ClickHouseClient;
  let unreachable: ClickHouseClient;
  let consumer: EvaluationConsumer | undefined;

  beforeAll(async () => {
    process.env.EVAL_FLUSH_INTERVAL_MS = '100';
    process.env.EVAL_DEBUG = 'false';
    containers = await Promise.all([
      new GenericContainer('redis:7-alpine').withExposedPorts(6379).start(),
      new GenericContainer('clickhouse/clickhouse-server:26.6')
        .withEnvironment({ CLICKHOUSE_USER: 'test', CLICKHOUSE_PASSWORD: 'test' })
        .withExposedPorts(8123)
        .withWaitStrategy(Wait.forHttp('/ping', 8123))
        .start(),
    ]);
    const [redisContainer, chContainer] = containers;
    redis = new Redis(redisContainer.getMappedPort(6379), redisContainer.getHost());
    const credentials = { username: 'test', password: 'test' };
    clickHouse = createClient({
      ...credentials,
      url: `http://${chContainer.getHost()}:${chContainer.getMappedPort(8123)}`,
    });
    unreachable = createClient({ ...credentials, url: 'http://127.0.0.1:1', log: { level: 127 } });

    const schema = readFileSync('clickhouse/schemma/schemma.sql', 'utf8');
    const table = schema.match(/CREATE TABLE evaluations_temp \([^;]*;/)![0];
    await clickHouse.command({ query: table.slice(0, -1) });
    // A merge would also remove duplicates, and hide a failure of the deduplication
    await clickHouse.command({ query: 'SYSTEM STOP MERGES evaluations_temp' });
  }, 180_000);

  afterAll(async () => {
    redis?.disconnect();
    await Promise.all([clickHouse?.close(), unreachable?.close()]);
    await Promise.all((containers ?? []).map((c) => c.stop()));
  });

  beforeEach(async () => {
    await redis.flushall();
    await clickHouse.command({ query: 'TRUNCATE TABLE evaluations_temp' });
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    await consumer?.onModuleDestroy();
    consumer = undefined;
    jest.restoreAllMocks();
  });

  const publish = (value: object) => redis.xadd(STREAM, '*', 'data', JSON.stringify([value]));

  /** Inserts for real and then fails, as when the answer of ClickHouse is lost. */
  const losingAnswers = (lose: (rows: unknown[]) => boolean) => ({
    insert: (async (args: { values: unknown[] }) => {
      const result = await clickHouse.insert(args as never);
      if (lose(args.values)) throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
      return result;
    }) as unknown as ClickHouseClient['insert'],
  });

  const start = async (client: Pick<ClickHouseClient, 'insert'> = clickHouse) => {
    consumer = new EvaluationConsumer(redis, client as ClickHouseClient);
    await consumer.onModuleInit();
  };

  const insertedPages = async () => {
    const result = await clickHouse.query({
      query: 'SELECT page_id FROM evaluations_temp ORDER BY page_id',
      format: 'JSONEachRow',
    });
    return (await result.json<{ page_id: number }>()).map((r) => r.page_id);
  };

  const pending = async () => ((await redis.xpending(STREAM, GROUP)) as [number])[0];

  const until = async (done: () => Promise<boolean>) => {
    for (let i = 0; i < 100; i++) {
      if (await done()) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('condition not reached');
  };

  it('reads what was published before its group existed', async () => {
    await publish(row(1));

    await start();

    await until(async () => (await redis.xlen(STREAM)) === 0);
    expect(await insertedPages()).toEqual([1]);
  });

  it.each([
    ['text as a number', { score: 'abc' }],
    ['a negative id', { page_id: -1 }],
    ['an invalid date', { evaluation_date: 'yesterday' }],
    ['a number out of range', { score: 1e12 }],
    ['text as a list', { directories_ids: 'x' }],
  ])('sets aside a message with %s and inserts the others', async (_, change) => {
    await publish(row(1));
    await publish(row(2, change));
    await publish(row(3));

    await start();

    await until(async () => (await redis.xlen(STREAM)) === 0);
    expect(await insertedPages()).toEqual([1, 3]);
    expect(await redis.xlen(DEAD)).toBe(1);
    expect(await pending()).toBe(0);
  });

  it('keeps everything while ClickHouse is unreachable, and inserts it afterwards', async () => {
    let down = true;
    let attempts = 0;
    await publish(row(1));
    await publish(row(2));

    await start({
      insert: ((args: never) => {
        attempts++;
        return (down ? unreachable : clickHouse).insert(args);
      }) as ClickHouseClient['insert'],
    });

    await until(async () => attempts >= 2);
    expect(await redis.xlen(STREAM)).toBe(2);
    expect(await redis.xlen(DEAD)).toBe(0);

    down = false;
    await until(async () => (await redis.xlen(STREAM)) === 0);
    expect(await insertedPages()).toEqual([1, 2]);
  });

  describe('inserts each message once', () => {
    it('when the answer is lost and new messages arrive before the retry', async () => {
      let lost = 0;
      await publish(row(1));
      await publish(row(2));

      await start(losingAnswers(() => lost++ === 0));
      await until(async () => lost >= 1);
      await publish(row(3));

      await until(async () => (await redis.xlen(STREAM)) === 0);
      expect(await insertedPages()).toEqual([1, 2, 3]);
    });

    it('when the server restarts before confirming the batch', async () => {
      let attempts = 0;
      await publish(row(1));
      await publish(row(2));
      await start(losingAnswers(() => ++attempts > 0));
      await until(async () => attempts >= 1);
      await consumer!.onModuleDestroy();

      await publish(row(3));
      expect(await redis.xlen(STREAM)).toBe(3);
      await start();

      await until(async () => (await redis.xlen(STREAM)) === 0);
      expect(await insertedPages()).toEqual([1, 2, 3]);
      expect(await redis.exists(`${STREAM}:inflight`)).toBe(0);
    });

    it('when it is interrupted while setting a bad message aside', async () => {
      let lost = 0;
      await publish(row(1));
      await publish(row(2, { score: 'abc' }));
      await publish(row(3));

      // only the first insert of a single row
      await start(losingAnswers((rows) => rows.length === 1 && lost++ === 0));

      await until(async () => (await redis.xlen(STREAM)) === 0);
      expect(await insertedPages()).toEqual([1, 3]);
      expect(await redis.xlen(DEAD)).toBe(1);
    });

    it('keeps rows of different messages that have the same content', async () => {
      await publish(row(1));
      await start();
      await until(async () => (await redis.xlen(STREAM)) === 0);

      await publish(row(1));

      await until(async () => (await redis.xlen(STREAM)) === 0);
      expect(await insertedPages()).toEqual([1, 1]);
    });

    it('when the unconfirmed batch is larger than a page of the recovery', async () => {
      const pipeline = redis.pipeline();
      for (let page = 1; page <= 1200; page++) {
        pipeline.xadd(STREAM, '*', 'data', JSON.stringify([row(page)]));
      }
      await pipeline.exec();

      // A long interval, so that the batch is closed by its size and spans two pages of 500
      process.env.EVAL_FLUSH_INTERVAL_MS = '60000';
      let attempts = 0;
      await start(losingAnswers(() => ++attempts > 0));
      process.env.EVAL_FLUSH_INTERVAL_MS = '100';
      await until(async () => attempts >= 1);
      await consumer!.onModuleDestroy();
      const batch = JSON.parse((await redis.get(`${STREAM}:inflight`))!) as string[];
      expect(batch).toHaveLength(1000);

      await start();

      await until(async () => (await redis.xlen(STREAM)) === 0);
      const pages = await insertedPages();
      expect(pages).toHaveLength(1200);
      expect(new Set(pages).size).toBe(1200);
    });

    it('when Redis fails while confirming the batch', async () => {
      const failing = {
        xack: () => failing,
        xdel: () => failing,
        del: () => failing,
        exec: jest.fn().mockRejectedValue(new Error('Redis down')),
      };
      jest.spyOn(redis, 'multi').mockReturnValueOnce(failing as never);
      await publish(row(1));
      await publish(row(2));

      await start();
      await until(async () => failing.exec.mock.calls.length === 1);
      await publish(row(3));

      await until(async () => (await redis.xlen(STREAM)) === 0);
      expect(await insertedPages()).toEqual([1, 2, 3]);
      expect(await pending()).toBe(0);
    });

    it('when the first recovery fails and has to be repeated', async () => {
      let attempts = 0;
      await publish(row(1));
      await publish(row(2));
      await start(losingAnswers(() => ++attempts > 0));
      await until(async () => attempts >= 1);
      await consumer!.onModuleDestroy();
      await publish(row(3));

      const get = jest.spyOn(redis, 'get').mockRejectedValueOnce(new Error('Redis down'));
      await start();

      await until(async () => (await redis.xlen(STREAM)) === 0);
      expect(get.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(await insertedPages()).toEqual([1, 2, 3]);
    });
  });

  it('sets aside a message that is not valid JSON', async () => {
    await publish(row(1));
    await redis.xadd(STREAM, '*', 'data', 'not json');
    await publish(row(3));

    await start();

    await until(async () => (await insertedPages()).length === 2 && (await pending()) === 0);
    expect(await insertedPages()).toEqual([1, 3]);
    expect(await redis.xlen(DEAD)).toBe(1);
  });

  it('warns when the table does not deduplicate', async () => {
    await clickHouse.command({ query: 'CREATE DATABASE IF NOT EXISTS old' });
    await clickHouse.command({
      query: 'CREATE TABLE IF NOT EXISTS old.evaluations_temp (a UInt8) ENGINE = MergeTree ORDER BY a',
    });
    const warn = jest.spyOn(Logger.prototype, 'warn');
    const old = createClient({
      username: 'test',
      password: 'test',
      url: `http://${containers[1].getHost()}:${containers[1].getMappedPort(8123)}`,
      database: 'old',
    });

    await start(old);

    await until(async () =>
      warn.mock.calls.some(([m]) => String(m).includes('non_replicated_deduplication_window')),
    );
    await old.close();
  });
});
