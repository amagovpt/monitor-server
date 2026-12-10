import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { QUEUE_NAMES } from 'src/core/queues/queues.config';
import { Job } from 'bullmq';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm/repository/Repository.js';
import { Outbox, OutboxStatus } from 'src/core/outbox/outbox.entity';
import { AuthorizationRegistry } from '../registry/authorization.registry';
import { AuthRegistryHandlers } from './payload.types';
import { AppLoggerService } from 'src/core/app-logger/app-logger.service';
import { AuthorizationJobSchema } from './job.schemas';
export interface AuthorizationJobData<T extends keyof AuthRegistryHandlers> {
  outboxId: string;
  action: keyof AuthRegistryHandlers;
  payload: AuthRegistryHandlers[T];
}
@Processor(QUEUE_NAMES.AUTHORIZATION)
export class AuthorizationWorker extends WorkerHost {
  constructor(
    @InjectRepository(Outbox) private readonly outboxRepository: Repository<Outbox>,
    private readonly registry: AuthorizationRegistry,
    private readonly logger: AppLoggerService,
  ) {
    super();
    this.logger.setContext(AuthorizationWorker.name);
  }

  async process(
    job: Job<AuthorizationJobData<keyof AuthRegistryHandlers>, any, string>,
  ): Promise<any> {
    AuthorizationJobSchema.parse(job.data);

    this.logger.debug(
      `Processing job ${job.id}: ${job.data.payload.action} (outbox ${job.data.outboxId})`,
    );
    await this.outboxRepository.update(job.data.outboxId, {
      status: OutboxStatus.PROCESSING,
      startedAt: new Date(),
    });
    const payload = job.data.payload;
    await this.registry.execute(payload.action, payload);

    return { success: true };
  }

  @OnWorkerEvent('completed')
  async onCompleted(job: Job) {
    await this.outboxRepository.update(job.data.outboxId, {
      status: OutboxStatus.COMPLETED,
    });
  }

  /** The message stays processing: the relayer sends it again, or gives up on it. */
  @OnWorkerEvent('failed')
  async onFailed(job: Job, error: Error) {
    console.error(`❌ Job ${job.id} falhou: ${error.message}`);
    await this.outboxRepository.update(job.data.outboxId, {
      errorReason: error.message,
    });
  }
}
