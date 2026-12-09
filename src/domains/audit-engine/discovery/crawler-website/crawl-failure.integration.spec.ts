import { Job, Queue, UnrecoverableError, Worker, WorkerOptions } from 'bullmq';
import { GenericContainer, StartedTestContainer, Wait } from 'testcontainers';

import { CrawlPrivateWorker } from './processors/crawler-private.processor';
import { CrawlPublicWorker } from './processors/crawler-public.processor';

// The same options the service uses for crawl jobs
const JOB_OPTIONS = { attempts: 3, removeOnFail: true, removeOnComplete: true };

/** Which failures of a real BullMQ job the crawl processors report to the user. */
describe.each<[string, new (...args: any[]) => any]>([
  ['public', CrawlPublicWorker],
  ['private', CrawlPrivateWorker],
])('%s crawl: reporting a failed job', (name, Processor) => {
  let redis: StartedTestContainer;
  let connection: { host: string; port: number };

  beforeAll(async () => {
    redis = await new GenericContainer('redis:7-alpine')
      .withExposedPorts(6379)
      .withWaitStrategy(Wait.forLogMessage('Ready to accept connections'))
      .start();
    connection = { host: redis.getHost(), port: redis.getMappedPort(6379) };
  }, 120_000);

  afterAll(async () => {
    await redis?.stop();
  });

  /** Runs one job until BullMQ gives up and returns what the processor did on each failure. */
  async function failures(
    queueName: string,
    run: () => Promise<void>,
    options: Partial<WorkerOptions> = {},
  ) {
    const publisher = { notifyUser: jest.fn(), broadcastToGroups: jest.fn() };
    const deadLetters = { add: jest.fn() };
    const processor = Object.assign(Object.create(Processor.prototype), {
      SsePublisherService: publisher,
      ssePublisherService: publisher,
      dlqQueue: deadLetters,
      crawlerWebsiteRepository: { update: jest.fn() },
      logger: { error: jest.fn(), log: jest.fn(), warn: jest.fn() },
    });
    const queue = new Queue(`${name}-${queueName}`, { connection });
    const worker = new Worker(queue.name, run, { connection, ...options });
    worker.on('error', () => {});
    const handled: Promise<void>[] = [];
    let count = 0;
    const done = new Promise<void>((resolve) => {
      worker.on('failed', (job: Job | undefined, error: Error) => {
        count++;
        handled.push(processor.onFailed(job, error));
        if (job?.finishedOn) resolve();
      });
    });

    await queue.add('crawl', { userId: 7, crawlerId: 1, websiteId: 2 }, JOB_OPTIONS);
    await done;
    await Promise.all(handled);
    await worker.close(true);
    await queue.close();

    const reported = publisher.notifyUser.mock.calls.filter(([, e]) => e === 'crawler:failed');
    return {
      failures: count,
      reported: reported.length,
      deadLettered: deadLetters.add.mock.calls.length,
    };
  }

  it('reports once, after the last attempt', async () => {
    const result = await failures('attempts', async () => {
      throw new Error('blocked');
    });

    expect(result).toEqual({ failures: 3, reported: 1, deadLettered: 1 });
  });

  it('reports an error that is not retried', async () => {
    const result = await failures('unrecoverable', async () => {
      throw new UnrecoverableError('no such site');
    });

    expect(result).toEqual({ failures: 1, reported: 1, deadLettered: 1 });
  });

  it('reports a job that stalled too often, with attempts still left', async () => {
    // Never renews its lock nor finishes, like a worker that died
    const result = await failures('stalled', () => new Promise<void>(() => {}), {
      concurrency: 5,
      skipLockRenewal: true,
      lockDuration: 500,
      stalledInterval: 400,
    });

    expect(result).toEqual({ failures: 1, reported: 1, deadLettered: 1 });
  }, 30_000);
});
