import { CreateBucketCommand, S3Client } from '@aws-sdk/client-s3';
import { getQueueToken } from '@nestjs/bullmq';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Queue } from 'bullmq';
import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import { GenericContainer, StartedTestContainer, Wait } from 'testcontainers';

import { OutboxRelayerService } from 'src/core/outbox/outbox.cron';
import { Outbox } from 'src/core/outbox/outbox.entity';
import { OutboxRouter } from 'src/core/outbox/outbox.router';
import { OutboxService } from 'src/core/outbox/outbox.service';
import { QUEUE_NAMES } from 'src/core/queues/queues.config';
import { setupPostgres } from 'test/db/postgres-harness';
import {
  AMS,
  createInstitution,
  createPage,
  createPageContext,
  createUser,
  createWebsite,
  MONITOR,
} from 'test/factories';
import { EvaluationUpload, EvaluationUploadStatus } from './evaluation-upload.entity';
import { EvaluationUploadEventsListener } from './events/evaluation-upload.events';
import { EvaluationUploadService } from './evaluation-upload.service';
import { MAX_REPORT_BYTES } from './report/report-rules';
import { UploadStorage, uploadPath } from './storage/upload-storage';

/** Real Postgres, Redis, outbox and queue, with an S3 mock. */
describe('Evaluation upload', () => {
  const db = setupPostgres();
  let redis: StartedTestContainer;
  let s3: StartedTestContainer;
  let queue: Queue;
  let storage: UploadStorage;
  let service: EvaluationUploadService;
  let relayer: OutboxRelayerService;
  let websiteId: number;
  let pageId: number;
  let userId: number;
  const URL_OF_PAGE = 'https://www.a.pt/pagina';

  beforeAll(async () => {
    [redis, s3] = await Promise.all([
      new GenericContainer('redis:7-alpine')
        .withExposedPorts(6379)
        .withWaitStrategy(Wait.forLogMessage('Ready to accept connections'))
        .start(),
      new GenericContainer('adobe/s3mock:latest')
        .withExposedPorts(9090)
        .withWaitStrategy(Wait.forListeningPorts())
        .start(),
    ]);
    const config = {
      endpoint: `http://${s3.getHost()}:${s3.getMappedPort(9090)}`,
      region: 'eu-west-1',
      forcePathStyle: true,
      credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
    };
    await new S3Client(config).send(new CreateBucketCommand({ Bucket: 'reports' }));
    storage = new UploadStorage('reports', config);
    queue = new Queue(QUEUE_NAMES.EVAL_UPLOAD, {
      connection: { host: redis.getHost(), port: redis.getMappedPort(6379) },
    });
    await db.dataSource.query(readFileSync('postgres/views/v_institution_websites.sql', 'utf8'));
  }, 180_000);

  afterAll(async () => {
    await queue?.close();
    await Promise.all([redis?.stop(), s3?.stop()]);
  });

  beforeEach(async () => {
    await queue.obliterate({ force: true });
    await db.dataSource.query(
      'TRUNCATE websites, institutions, users, outbox RESTART IDENTITY CASCADE',
    );
    const institutionId = (await createInstitution(db.dataSource)).id;
    websiteId = (await createWebsite(db.dataSource, { institutionId })).id;
    pageId = (await createPage(db.dataSource, { websiteId, url: URL_OF_PAGE })).id;
    await createPageContext(db.dataSource, { pageId, contextId: AMS });
    userId = (await createUser(db.dataSource)).id;

    service = new EvaluationUploadService(db.dataSource, storage, new OutboxService());
    const moduleRef = {
      get: (token: string) => {
        expect(token).toBe(getQueueToken(QUEUE_NAMES.EVAL_UPLOAD));
        return queue;
      },
    };
    relayer = new OutboxRelayerService(
      db.dataSource.getRepository(Outbox),
      new OutboxRouter(moduleRef as never),
      db.dataSource,
      {} as never,
    );
  });

  const report = (metadata: object = {}, html = '<html></html>') =>
    JSON.stringify({
      hash: createHash('sha256').update('x').digest('hex'),
      metadata: {
        title: 't',
        url: URL_OF_PAGE,
        evaluatedAt: new Date().toISOString(),
        ...metadata,
      },
      snapshot: { html },
    });

  /** As the browser does: asks for the URL and puts the file there. */
  async function send(body: string): Promise<string> {
    const { uploadId, url } = await service.requestUpload(websiteId, pageId);
    const res = await fetch(url, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body,
    });
    expect(res.status).toBe(200);
    return uploadId;
  }
  const complete = (uploadId: string) => service.confirmUpload(websiteId, pageId, uploadId, userId);
  const stored = () => db.dataSource.getRepository(EvaluationUpload).find();
  const fileExists = async (uploadId: string) => {
    const file = await storage.open(uploadPath(pageId, uploadId));
    file?.start.destroy();
    return !!file;
  };

  it('records an accepted report and puts it in the queue through the outbox', async () => {
    const uploadId = await send(report({}, 'a'.repeat(1_000_000)));

    await expect(complete(uploadId)).resolves.toMatchObject({
      uploadId,
      status: EvaluationUploadStatus.PENDING,
    });
    await relayer.processOutbox();

    const [job] = await queue.getJobs(['waiting', 'delayed']);
    expect(job.data).toMatchObject({
      outboxId: job.id,
      payload: {
        uploadId,
        s3Path: uploadPath(pageId, uploadId),
        websiteId,
        pageId,
        url: URL_OF_PAGE,
        userId,
        directoryIds: [],
      },
    });
    expect(job.data.payload.institutionId).toBeGreaterThan(0);
    expect(await service.listPageUploads(websiteId, pageId)).toMatchObject([{ uploadId }]);
  });

  it('can be completed twice, even at the same time, but is recorded once', async () => {
    const uploadId = await send(report());

    const both = await Promise.all([complete(uploadId), complete(uploadId)]);
    expect(both.map((upload) => upload.uploadId)).toEqual([uploadId, uploadId]);
    await expect(complete(uploadId)).resolves.toMatchObject({ uploadId });

    expect(await stored()).toHaveLength(1);
    expect(await db.dataSource.getRepository(Outbox).count()).toBe(1);
  });

  it('uses the idempotency key as the id of the upload', async () => {
    const key = 'A1B2C3D4-0000-4000-8000-000000000001';

    const first = await service.requestUpload(websiteId, pageId, key);
    const second = await service.requestUpload(websiteId, pageId, key);

    expect(first.uploadId).toBe(key.toLowerCase());
    expect(second.uploadId).toBe(first.uploadId);
    await expect(service.requestUpload(websiteId, pageId, '../outra')).rejects.toThrow(
      BadRequestException,
    );
  });

  it('does not accept for a page the key used for another', async () => {
    const uploadId = await send(report());
    await complete(uploadId);
    const other = (await createPage(db.dataSource, { websiteId, url: 'https://www.a.pt/b' })).id;
    await createPageContext(db.dataSource, { pageId: other, contextId: AMS });

    await expect(service.requestUpload(websiteId, other, uploadId)).rejects.toThrow(
      ConflictException,
    );
  });

  it.each([
    ['of another URL', () => report({ url: 'https://www.a.pt/outra' })],
    ['of another quarter', () => report({ evaluatedAt: '2020-01-01T00:00:00Z' })],
    ['that is not a report', () => '{"a":1}'],
    ['that is empty', () => ''],
    ['that is too large', () => report({}, 'a'.repeat(MAX_REPORT_BYTES))],
  ])('refuses and removes a file %s', async (_name, body) => {
    const uploadId = await send(body());

    await expect(complete(uploadId)).rejects.toThrow(BadRequestException);

    expect(await stored()).toEqual([]);
    expect(await fileExists(uploadId)).toBe(false);
  });

  it('refuses to complete a file that never arrived', async () => {
    const { uploadId } = await service.requestUpload(websiteId, pageId);

    await expect(complete(uploadId)).rejects.toThrow('not received');
  });

  it.each([
    ['removed', 'UPDATE pages SET deleted_at = NOW()'],
    ['archived', 'UPDATE pages SET archived_at = NOW()'],
    ['only of MyMonitor', `UPDATE page_contexts SET context_id = ${MONITOR}`],
  ])('does not accept a page that is %s', async (_name, change) => {
    await db.dataSource.query(change);

    await expect(service.requestUpload(websiteId, pageId)).rejects.toThrow(NotFoundException);
  });

  it('does not accept a page of another website', async () => {
    await expect(service.requestUpload(websiteId + 1, pageId)).rejects.toThrow(NotFoundException);
  });

  it('tells the owner once the upload is finished, and not before', async () => {
    const sse = { notifyUser: jest.fn() };
    const listener = new EvaluationUploadEventsListener(db.dataSource, sse as never);
    const uploadId = await send(report());
    await complete(uploadId);
    const [message] = await db.dataSource.getRepository(Outbox).find();

    await listener.onFinished({ jobId: message.id });
    expect(sse.notifyUser).not.toHaveBeenCalled();

    await db.dataSource
      .getRepository(EvaluationUpload)
      .update(uploadId, { status: EvaluationUploadStatus.FAILED, errorMessage: 'bad hash' });
    await listener.onFinished({ jobId: message.id });

    expect(sse.notifyUser).toHaveBeenCalledWith(
      userId,
      'evaluation-upload:finished',
      expect.objectContaining({ uploadId, status: 'FAILED', errorMessage: 'bad hash' }),
    );
  });
});
