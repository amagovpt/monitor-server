import { Queue, Worker } from 'bullmq';
import { GenericContainer, StartedTestContainer, Wait } from 'testcontainers';

import { QueueMetricsService } from './queue-metrics.service';
import { QUEUE_NAMES } from './queues.config';

/** Real Redis and BullMQ queues. */
describe('evaluation queue counts', () => {
  let redis: StartedTestContainer;
  let connection: { host: string; port: number };
  const queues: Queue[] = [];
  const open = (name: string) => {
    const queue = new Queue(name, { connection });
    queues.push(queue);
    return queue;
  };

  beforeAll(async () => {
    redis = await new GenericContainer('redis:7-alpine')
      .withExposedPorts(6379)
      .withWaitStrategy(Wait.forLogMessage('Ready to accept connections'))
      .start();
    connection = { host: redis.getHost(), port: redis.getMappedPort(6379) };
  }, 120_000);

  afterAll(async () => {
    await Promise.all(queues.map((queue) => queue.close()));
    await redis?.stop();
  });

  it('tells AMS, MyMonitor and quarterly apart, with dead letters consumed or not', async () => {
    const [ams, amsDlq, monitor, monitorDlq, quarterly, quarterlyDlq] = [
      QUEUE_NAMES.EVAL_PRIVATE,
      QUEUE_NAMES.EVAL_PRIVATE_DLQ,
      QUEUE_NAMES.EVAL_PUBLIC,
      QUEUE_NAMES.EVAL_PUBLIC_DLQ,
      QUEUE_NAMES.EVAL_QUARTERLY,
      QUEUE_NAMES.EVAL_QUARTERLY_DLQ,
    ].map(open);

    // A paused queue still has its jobs waiting
    await ams.pause();
    await ams.add('evaluate', {});
    await ams.add('evaluate', {}, { delay: 60_000 });
    await monitor.add('evaluate', {});
    await quarterlyDlq.add('failed-job', {});

    // The server consumes this dead letter queue, so its errors end up completed
    await monitorDlq.add('failed-job', {});
    await monitorDlq.add('failed-job', {});
    const consumer = new Worker(monitorDlq.name, async () => {}, { connection });
    let consumed = 0;
    await new Promise<void>((resolve) =>
      consumer.on('completed', () => ++consumed === 2 && resolve()),
    );
    await consumer.close();

    const service = new QueueMetricsService(
      ams,
      amsDlq,
      monitor,
      monitorDlq,
      quarterly,
      quarterlyDlq,
    );

    await expect(service.getEvaluationMetrics()).resolves.toEqual({
      ams: { waiting: 2, active: 0, errors: 0 },
      monitor: { waiting: 1, active: 0, errors: 2 },
      quarterly: { waiting: 0, active: 0, errors: 1 },
    });
  });
});
