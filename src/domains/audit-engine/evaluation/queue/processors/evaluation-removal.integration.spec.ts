import { ConfigService } from '@nestjs/config';

import { Outbox } from 'src/core/outbox/outbox.entity';
import { OutboxService } from 'src/core/outbox/outbox.service';
import { setupPostgres } from 'test/db/postgres-harness';
import { createEvaluation, createEvaluationArtifact } from 'test/factories';
import { Evaluation } from '../../entities/evaluation.entity';
import { EvaluationArtifact } from '../../entities/evaluation-artifacts.entity';
import { EvaluationRepository } from '../../evaluation.repository';
import { EvaluationDeleteWorker } from './evaluation-delete.queue';
import { EvaluationRegistry } from '../../registry/evaluation.registry';
import { EvaluationS3StorageStrategy } from '../../strategies/storage/evaluation-s3-aws-storage.strategy';

/**
 * Repository -> outbox -> worker -> registry -> storage.
 * S3 and ClickHouse are mocked; the job has the shape the OutboxRouter sends.
 */
describe('Evaluation removal (Postgres)', () => {
  const db = setupPostgres();
  const logger = { setContext() {}, log() {}, error() {}, warn() {}, debug() {} };
  const s3 = { send: jest.fn() };
  const clickHouse = { command: jest.fn() };

  beforeEach(async () => {
    jest.resetAllMocks();
    s3.send.mockResolvedValue({});
    await db.dataSource.query('TRUNCATE websites, outbox CASCADE');
  });

  const repository = (outbox: OutboxService = new OutboxService()) =>
    new EvaluationRepository(
      db.dataSource.getRepository(Evaluation),
      logger as never,
      new ConfigService(),
      {} as never,
      outbox,
    );

  const newEvaluation = async (data: Partial<Evaluation> = {}, keys: string[] = []) => {
    const evaluation = await createEvaluation(db.dataSource, {
      evaluationDate: new Date('2025-03-01T00:00:00Z'),
      ...data,
    });
    for (const [index, storageKey] of keys.entries()) {
      await createEvaluationArtifact(db.dataSource, {
        evaluationId: evaluation.id,
        artifactType: (['html', 'assertions'] as const)[index],
        storageKey,
      });
    }
    return db.dataSource.getRepository(Evaluation).findOneByOrFail({ id: evaluation.id });
  };

  /** Runs the queued event through the worker, as the relayer and router would. */
  const consume = async () => {
    const [event] = await db.dataSource.getRepository(Outbox).find();
    const storage = new EvaluationS3StorageStrategy(
      logger as never,
      db.dataSource.getRepository(EvaluationArtifact),
    );
    Object.assign(storage, { s3Client: s3 });
    const worker = new EvaluationDeleteWorker(
      db.dataSource.getRepository(Outbox),
      new EvaluationRegistry(clickHouse as never, storage, {} as never),
    );

    await worker.process({ data: { outboxId: event.id, payload: event.payload } } as never);
  };
  const deletedKeys = () =>
    s3.send.mock.calls.flatMap(([command]) =>
      command.input.Delete.Objects.map((object: { Key: string }) => object.Key),
    );

  it('deletes the files and the analytics data of the removed evaluation only', async () => {
    const evaluation = await newEvaluation({}, ['a.html', 'a.json']);
    await newEvaluation({}, ['kept.html']);

    await repository().deleteEvaluation(evaluation, 1);
    await consume();

    expect(deletedKeys().sort()).toEqual(['a.html', 'a.json']);
    expect(clickHouse.command).toHaveBeenCalledWith(
      expect.objectContaining({ query_params: { evaluationId: evaluation.id } }),
    );
    expect(await db.dataSource.getRepository(EvaluationArtifact).count()).toBe(1);
  });

  it('removes an evaluation without date or files', async () => {
    const evaluation = await newEvaluation({ evaluationDate: undefined });

    await repository().deleteEvaluation(evaluation, 1);
    await consume();

    expect(await db.dataSource.getRepository(Evaluation).count()).toBe(0);
    expect(s3.send).not.toHaveBeenCalled();
    expect(clickHouse.command).toHaveBeenCalled();
  });

  it('keeps the evaluation and reports the error when the event cannot be queued', async () => {
    const evaluation = await newEvaluation({}, ['a.html']);
    const failing = { putInOutbox: () => Promise.reject(new Error('down')) };

    await expect(
      repository(failing as unknown as OutboxService).deleteEvaluation(evaluation, 1),
    ).rejects.toThrow('down');

    expect(await db.dataSource.getRepository(Evaluation).count()).toBe(1);
    expect(await db.dataSource.getRepository(EvaluationArtifact).count()).toBe(1);
  });

  it('fails the job when S3 refuses a file, so that it is retried', async () => {
    const evaluation = await newEvaluation({}, ['a.html']);
    s3.send.mockResolvedValue({ Errors: [{ Key: 'a.html' }] });

    await repository().deleteEvaluation(evaluation, 1);

    await expect(consume()).rejects.toThrow('S3 partial delete failure');
    expect(clickHouse.command).not.toHaveBeenCalled();
  });
});
