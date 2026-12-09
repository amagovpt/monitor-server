import { OnQueueEvent, QueueEventsHost, QueueEventsListener } from '@nestjs/bullmq';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

import { Outbox } from 'src/core/outbox/outbox.entity';
import { QUEUE_NAMES } from 'src/core/queues/queues.config';
import { SsePublisherService } from 'src/core/sse/sse-publisher.service';
import { EvaluationUpload, EvaluationUploadStatus } from '../evaluation-upload.entity';

const FINISHED = [EvaluationUploadStatus.COMPLETED, EvaluationUploadStatus.FAILED];

/** Tells who uploaded a report that the worker is done with it. */
@QueueEventsListener(QUEUE_NAMES.EVAL_UPLOAD)
export class EvaluationUploadEventsListener extends QueueEventsHost {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly sse: SsePublisherService,
  ) {
    super();
  }

  @OnQueueEvent('completed')
  @OnQueueEvent('failed')
  async onFinished({ jobId }: { jobId: string }): Promise<void> {
    // The job is already gone: its id is the one of the outbox message
    const message = await this.dataSource.getRepository(Outbox).findOneBy({ id: jobId });
    if (!message) return;

    const upload = await this.dataSource
      .getRepository(EvaluationUpload)
      .findOneBy({ id: message.payload.uploadId });
    if (!upload?.createdById || !FINISHED.includes(upload.status)) return;

    const { id: uploadId, pageId, status, errorMessage, evaluationId } = upload;
    await this.sse.notifyUser(upload.createdById, 'evaluation-upload:finished', {
      event: 'evaluation-upload:finished',
      uploadId,
      pageId,
      status,
      errorMessage,
      evaluationId,
    });
  }
}
