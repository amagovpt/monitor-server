import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { BullBoardModule } from '@bull-board/nestjs';
import { QUEUE_NAMES, DEFAULT_JOB_OPTIONS } from './queues.config';
import { ConfigService } from '@nestjs/config';
import { QueueMetricsService } from './queue-metrics.service';
import { QueuesController } from './queue.controller';
import { BoardAccessModule, boardQueue, boardRootOptions } from './board/board.module';
import { BullMQOtel } from 'bullmq-otel';

// Retention (in seconds) for jobs kept in the evaluation DLQs
const EVAL_DLQ_RETENTION = {
  age: 7 * 24 * 60 * 60,
  count: 1000,
};

const EVAL_DLQ_JOB_OPTIONS = {
  ...DEFAULT_JOB_OPTIONS,
  removeOnComplete: { ...EVAL_DLQ_RETENTION },
  removeOnFail: { ...EVAL_DLQ_RETENTION },
};

/**
 * Only for the queues of evaluations, uploads and crawls, and their workers: BullMQ carries
 * the trace of whoever adds a job to whoever processes it.
 */
const TRACED = {
  telemetry: new BullMQOtel({
    tracerName: process.env.OTEL_SERVICE_NAME || 'monitor-server',
    meterName: process.env.OTEL_SERVICE_NAME || 'monitor-server',
    enableMetrics: true,
  }),
};

@Module({
  imports: [
    BoardAccessModule,
    BullModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => {
        const redisPassword = configService.get<string>('REDIS_PASSWORD');
        return {
          connection: {
            host: configService.get<string>('REDIS_HOST'),
            port: configService.get<number>('REDIS_PORT'),
            db: configService.get<number>('REDIS_DB_BULL') || 0,
            ...(redisPassword ? { password: redisPassword } : {}),
          },
        };
      },
    }),
    BullModule.registerQueue(
      {
        ...TRACED,
        name: QUEUE_NAMES.CRAWL_PRIVATE,
        defaultJobOptions: {
          ...DEFAULT_JOB_OPTIONS,
          removeOnFail: {
            age: 20,
            count: 1000,
          },
          removeOnComplete: {
            age: 20,
            count: 1000,
          },
        },
      },
      {
        ...TRACED,
        name: QUEUE_NAMES.EVAL_PUBLIC,
        defaultJobOptions: {
          ...DEFAULT_JOB_OPTIONS,
          removeOnFail: {
            age: 20,
            count: 1000,
          },
          removeOnComplete: {
            age: 20,
            count: 1000,
          },
        },
      },
      {
        name: QUEUE_NAMES.EVAL_PUBLIC_DLQ,
        defaultJobOptions: EVAL_DLQ_JOB_OPTIONS,
      },
      {
        ...TRACED,
        name: QUEUE_NAMES.EVAL_PRIVATE,
        defaultJobOptions: DEFAULT_JOB_OPTIONS,
      },
      {
        name: QUEUE_NAMES.EVAL_PRIVATE_DLQ,
        defaultJobOptions: EVAL_DLQ_JOB_OPTIONS,
      },
      {
        ...TRACED,
        name: QUEUE_NAMES.CRAWL_PUBLIC,
        defaultJobOptions: DEFAULT_JOB_OPTIONS,
      },
      { ...TRACED, name: QUEUE_NAMES.QUARTERLY_PAGE_DISPATCH },
      { ...TRACED, name: QUEUE_NAMES.EVAL_QUARTERLY, defaultJobOptions: DEFAULT_JOB_OPTIONS },
      { name: QUEUE_NAMES.EVAL_QUARTERLY_DLQ, defaultJobOptions: EVAL_DLQ_JOB_OPTIONS },
      { ...TRACED, name: QUEUE_NAMES.EVAL_UPLOAD },
      { name: QUEUE_NAMES.EVAL_UPLOAD_DLQ },
      { name: QUEUE_NAMES.CRAWL_PRIVATE_DLQ },
      { name: QUEUE_NAMES.CRAWL_PUBLIC_DLQ },
      { ...TRACED, name: QUEUE_NAMES.PRIVATE_PAGE_DISPATCH },
      { ...TRACED, name: QUEUE_NAMES.PUBLIC_PAGE_DISPATCH },
      { name: QUEUE_NAMES.AUTHORIZATION, defaultJobOptions: DEFAULT_JOB_OPTIONS },
      { name: QUEUE_NAMES.EVALUATION_RESOURCE, defaultJobOptions: DEFAULT_JOB_OPTIONS },
      { name: QUEUE_NAMES.EVALUATION_RESOURCE_DLQ },
      { name: QUEUE_NAMES.OUTBOX_DLQ },
      {
        name: QUEUE_NAMES.EVAL_PRIVATE_ROLLBACK,
        defaultJobOptions: {
          attempts: 3,
          delay: 1 * 60 * 1000,
        },
      },
      {
        name: QUEUE_NAMES.EVAL_PRIVATE_ROLLBACK_DLQ,
      },
    ),
    BullBoardModule.forFeature(
      boardQueue(QUEUE_NAMES.CRAWL_PRIVATE),
      boardQueue(QUEUE_NAMES.EVAL_PUBLIC),
      boardQueue(QUEUE_NAMES.EVAL_PRIVATE),
      boardQueue(QUEUE_NAMES.CRAWL_PUBLIC),
      boardQueue(QUEUE_NAMES.AUTHORIZATION),
      boardQueue(QUEUE_NAMES.EVAL_PUBLIC_DLQ),
      boardQueue(QUEUE_NAMES.EVAL_PRIVATE_DLQ),
      boardQueue(QUEUE_NAMES.CRAWL_PRIVATE_DLQ),
      boardQueue(QUEUE_NAMES.CRAWL_PUBLIC_DLQ),
      boardQueue(QUEUE_NAMES.PRIVATE_PAGE_DISPATCH),
      boardQueue(QUEUE_NAMES.PUBLIC_PAGE_DISPATCH),
      boardQueue(QUEUE_NAMES.EVALUATION_RESOURCE),
      boardQueue(QUEUE_NAMES.EVALUATION_RESOURCE_DLQ),
      boardQueue(QUEUE_NAMES.OUTBOX_DLQ),
      boardQueue(QUEUE_NAMES.EVAL_UPLOAD),
      boardQueue(QUEUE_NAMES.EVAL_UPLOAD_DLQ),
      boardQueue(QUEUE_NAMES.QUARTERLY_PAGE_DISPATCH),
      boardQueue(QUEUE_NAMES.EVAL_QUARTERLY),
      boardQueue(QUEUE_NAMES.EVAL_QUARTERLY_DLQ),
    ),
    BullBoardModule.forRootAsync(boardRootOptions),
  ],
  controllers: [QueuesController],
  providers: [QueueMetricsService],
  exports: [BullModule, QueueMetricsService],
})
export class QueuesModule {}
