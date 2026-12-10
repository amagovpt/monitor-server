import { getQueueToken } from '@nestjs/bullmq';
import { Queue, Worker } from 'bullmq';
import { GenericContainer, StartedTestContainer, Wait } from 'testcontainers';

import { AuthorizationWorker } from 'src/core/authorization/queue/authorization.queue';
import { QUEUE_NAMES } from 'src/core/queues/queues.config';
import { setupPostgres } from 'test/db/postgres-harness';
import { MAX_RESENDS, OutboxRelayerService, STALE_AFTER_MS } from './outbox.cron';
import { Outbox, OutboxStatus } from './outbox.entity';
import { OutboxRouter } from './outbox.router';
import { AUTHORIZATION_ACTION } from '../authorization/registry/registry.keys';

const { PENDING, PROCESSING, COMPLETED, FAILED } = OutboxStatus;

/** Real Postgres, Redis and BullMQ queues. */
describe('Outbox', () => {
  const db = setupPostgres();
  let redis: StartedTestContainer;
  let connection: { host: string; port: number };
  let queue: Queue;
  let deadLetters: Queue;
  let relayer: OutboxRelayerService;

  beforeAll(async () => {
    redis = await new GenericContainer('redis:7-alpine')
      .withExposedPorts(6379)
      .withWaitStrategy(Wait.forLogMessage('Ready to accept connections'))
      .start();
    connection = { host: redis.getHost(), port: redis.getMappedPort(6379) };
    queue = new Queue(QUEUE_NAMES.AUTHORIZATION, { connection });
    deadLetters = new Queue(QUEUE_NAMES.OUTBOX_DLQ, { connection });
  }, 120_000);

  afterAll(async () => {
    await queue?.close();
    await deadLetters?.close();
    await redis?.stop();
  });

  beforeEach(async () => {
    await queue.obliterate({ force: true });
    await deadLetters.obliterate({ force: true });
    await db.dataSource.query('DELETE FROM outbox');
    const moduleRef = {
      get: (token: string) => {
        expect(token).toBe(getQueueToken(QUEUE_NAMES.AUTHORIZATION));
        return queue;
      },
    };
    relayer = new OutboxRelayerService(
      outbox(),
      new OutboxRouter(moduleRef as never),
      db.dataSource,
      deadLetters,
    );
  });

  const outbox = () => db.dataSource.getRepository(Outbox);
  const longAgo = () => new Date(Date.now() - STALE_AFTER_MS - 60_000);
  const find = (id: string) => outbox().findOneByOrFail({ id });

  function message(fields: Partial<Outbox> = {}) {
    return outbox().save(
      outbox().create({
        aggregateType: 'WEBSITE',
        aggregateId: 1,
        eventType: 'authorization',
        payload: { action: AUTHORIZATION_ACTION.WEBSITE_CREATE },
        ...fields,
      }),
    );
  }

  /** Runs the queued jobs with the real outbox worker, until the queue has none left. */
  async function consume(execute: () => Promise<void>) {
    const logger = { debug: jest.fn(), setContext: jest.fn() };
    const consumer = new AuthorizationWorker(outbox(), { execute } as never, logger as never);
    const worker = new Worker(queue.name, (job) => consumer.process(job as never), { connection });
    const handled: Promise<void>[] = [];
    worker.on('completed', (job) => handled.push(consumer.onCompleted(job)));
    worker.on('failed', (job, error) => handled.push(consumer.onFailed(job!, error)));
    while (await queue.getJobCountByTypes('waiting', 'active', 'delayed')) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    await worker.close();
    await Promise.all(handled);
  }

  it('sends a pending message once, with a job that is not kept when it fails', async () => {
    const { id } = await message();

    await relayer.processOutbox();
    await relayer.processOutbox();

    const sent = await find(id);
    expect(sent).toMatchObject({ status: PROCESSING, attempts: 0 });
    expect(sent.startedAt).toBeInstanceOf(Date);
    const job = await queue.getJob(id);
    expect(job!.opts).toMatchObject({ attempts: 3, removeOnFail: true });
  });

  it('does not count a resend while the job is still in the queue', async () => {
    const { id } = await message();
    await relayer.processOutbox();
    await outbox().update(id, { startedAt: longAgo() });

    await relayer.processOutbox();

    const refreshed = await find(id);
    expect(refreshed.attempts).toBe(0);
    expect(Date.now() - refreshed.startedAt.getTime()).toBeLessThan(STALE_AFTER_MS);
    expect(await queue.getJobCountByTypes('waiting')).toBe(1);
  });

  it('resends a message whose job was lost, only after the time limit', async () => {
    const recent = await message({ status: PROCESSING, startedAt: new Date() });
    const lost = await message({ status: PROCESSING, startedAt: longAgo() });
    const withoutDate = await message({ status: PROCESSING });

    await relayer.processOutbox();

    expect((await find(lost.id)).attempts).toBe(1);
    expect(await queue.getJob(lost.id)).toBeDefined();
    expect(await queue.getJob(recent.id)).toBeUndefined();
    expect(await queue.getJob(withoutDate.id)).toBeUndefined();
  });

  it('replaces a failed job that stayed in the queue', async () => {
    const { id } = await message({ status: PROCESSING, startedAt: longAgo() });
    await queue.add('authorization', { outboxId: id }, { jobId: id });
    const worker = new Worker(
      queue.name,
      async () => {
        throw new Error('old failure');
      },
      { connection },
    );
    await new Promise((resolve) => worker.once('failed', resolve));
    await worker.close();

    await relayer.processOutbox();

    expect(await (await queue.getJob(id))!.getState()).toBe('waiting');
    expect((await find(id)).attempts).toBe(1);
  });

  it('moves it to the dead letter queue after the last resend', async () => {
    const { id } = await message({
      status: PROCESSING,
      startedAt: longAgo(),
      attempts: MAX_RESENDS,
      errorReason: 'FGA is down',
    });

    await relayer.processOutbox();

    expect((await find(id)).status).toBe(FAILED);
    expect(await queue.getJob(id)).toBeUndefined();
    const dead = await deadLetters.getJob(id);
    expect(dead!.data).toMatchObject({ outboxId: id, error: 'FGA is down' });
  });

  it('keeps a message that could not be sent as pending', async () => {
    const { id } = await message({ eventType: 'unknown' });

    await relayer.processOutbox();

    expect(await find(id)).toMatchObject({ status: PENDING, attempts: 1 });
  });

  it('records the start and the end of the work', async () => {
    const { id } = await message();
    await relayer.processOutbox();
    await outbox().update(id, { startedAt: longAgo() });
    let during: Outbox | undefined;

    await consume(async () => {
      during = await find(id);
    });

    expect(during!.status).toBe(PROCESSING);
    expect(Date.now() - during!.startedAt.getTime()).toBeLessThan(STALE_AFTER_MS);
    expect((await find(id)).status).toBe(COMPLETED);
  });

  it('leaves a failed message processing, to be sent again', async () => {
    const { id } = await message();
    await relayer.processOutbox();
    await (await queue.getJob(id))!.remove();
    await queue.add(
      'authorization',
      { outboxId: id, payload: { action: AUTHORIZATION_ACTION.WEBSITE_CREATE } },
      { jobId: id, attempts: 1 },
    );

    await consume(async () => {
      throw new Error('FGA is down');
    });

    expect(await find(id)).toMatchObject({ status: PROCESSING, errorReason: 'FGA is down' });
  });
});
