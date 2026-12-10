import { readFileSync } from 'fs';
import { Job, Queue, Worker } from 'bullmq';
import { GenericContainer, StartedTestContainer, Wait } from 'testcontainers';

import { QUEUE_NAMES } from 'src/core/queues/queues.config';
import { setupPostgres } from 'test/db/postgres-harness';
import {
  AMS,
  createEvaluation,
  createEvaluationContext,
  createInstitution,
  createPage,
  createPageContext,
  createDirectory,
  createDirectoryTags,
  createTag,
  createTagWebsite,
  createWebsite,
  MONITOR,
} from 'test/factories';
import { EvaluationTriggerType } from '../dto/request/evaluation-trigger.dto';
import { GlobalEvaluationRunService } from '../global-run/global-evaluation-run.service';
import { PrivatePageExtractorProcessor } from '../queue/processors/page-private.processor';
import {
  EvaluationCancellationService,
  EvaluationQueueGroup,
} from './evaluation-cancellation.service';

const { AMS: AMS_GROUP, MONITOR: MONITOR_GROUP, QUARTERLY } = EvaluationQueueGroup;

/** Real Postgres, Redis and BullMQ queues. */
describe('Cancelling evaluations', () => {
  const db = setupPostgres();
  let redis: StartedTestContainer;
  let connection: { host: string; port: number };
  let ams: Queue, amsDispatch: Queue, monitor: Queue, monitorDispatch: Queue;
  let quarterly: Queue, quarterlyDispatch: Queue;
  let service: EvaluationCancellationService;
  let runs: GlobalEvaluationRunService;
  let websiteId: number;
  let institutionId: number;

  beforeAll(async () => {
    redis = await new GenericContainer('redis:7-alpine')
      .withExposedPorts(6379)
      .withWaitStrategy(Wait.forLogMessage('Ready to accept connections'))
      .start();
    connection = { host: redis.getHost(), port: redis.getMappedPort(6379) };
    const open = (name: string) => new Queue(name, { connection });
    [ams, amsDispatch, monitor, monitorDispatch, quarterly, quarterlyDispatch] = [
      QUEUE_NAMES.EVAL_PRIVATE,
      QUEUE_NAMES.PRIVATE_PAGE_DISPATCH,
      QUEUE_NAMES.EVAL_PUBLIC,
      QUEUE_NAMES.PUBLIC_PAGE_DISPATCH,
      QUEUE_NAMES.EVAL_QUARTERLY,
      QUEUE_NAMES.QUARTERLY_PAGE_DISPATCH,
    ].map(open);

    await db.dataSource.query(readFileSync('postgres/views/v_institution_websites.sql', 'utf8'));
    await db.dataSource.query(
      `CREATE VIEW page_contexts_ams AS SELECT * FROM page_contexts WHERE context_id = ${AMS}`,
    );
  }, 120_000);

  afterAll(async () => {
    const queues = [ams, amsDispatch, monitor, monitorDispatch, quarterly, quarterlyDispatch];
    await Promise.all(queues.map((queue) => queue?.close()));
    await redis?.stop();
  });

  beforeEach(async () => {
    await redis.exec(['redis-cli', 'flushall']);
    await db.dataSource.query(
      'TRUNCATE websites, institutions, directories, tags, quarterly_evaluations_closure RESTART IDENTITY CASCADE',
    );
    institutionId = (await createInstitution(db.dataSource)).id;
    websiteId = (await createWebsite(db.dataSource, { institutionId })).id;
    runs = new GlobalEvaluationRunService(db.dataSource, quarterlyDispatch, quarterly, {} as never);
    service = new EvaluationCancellationService(
      db.dataSource,
      ams,
      amsDispatch,
      monitor,
      monitorDispatch,
      quarterly,
      quarterlyDispatch,
      runs,
    );
  });

  const newPage = async (status: string, contextId = AMS) => {
    const { id } = await createPage(db.dataSource, { websiteId });
    await createPageContext(db.dataSource, { pageId: id, contextId });
    await db.dataSource.query('UPDATE page_contexts SET page_status = $1 WHERE page_id = $2', [
      status,
      id,
    ]);
    return id;
  };
  const addJob = (queue: Queue, pageId: number, contextId = AMS) =>
    queue.add('evaluate-page', { pageId }, { jobId: `ctx-${contextId}-page-${pageId}` });
  const statusOf = async (pageId: number) =>
    (
      await db.dataSource.query('SELECT page_status FROM page_contexts WHERE page_id = $1', [
        pageId,
      ])
    )[0].page_status;
  const waiting = (queue: Queue) => queue.getJobCountByTypes('waiting', 'delayed');

  it('removes what has not started and gives each page back its status', async () => {
    const [fresh, evaluated, orphan, other] = [
      await newPage('QUEUED'),
      await newPage('QUEUED'),
      await newPage('QUEUED'), // left without a job by an earlier failure
      await newPage('QUEUED', MONITOR),
    ];
    const { id } = await createEvaluation(db.dataSource, { pageId: evaluated, score: '8.0' });
    await createEvaluationContext(db.dataSource, { evaluationId: id, contextId: AMS });
    await addJob(ams, fresh);
    await addJob(ams, evaluated);
    await addJob(monitor, other, MONITOR);
    await amsDispatch.add('website', { websiteId });

    await expect(service.cancel(AMS_GROUP, 1)).resolves.toEqual({ cancelled: 2 });

    expect(await statusOf(fresh)).toBe('PENDING');
    expect(await statusOf(evaluated)).toBe('EVALUATED');
    expect(await statusOf(orphan)).toBe('PENDING');
    expect(await waiting(ams)).toBe(0);
    expect(await waiting(amsDispatch)).toBe(0);
    expect(await statusOf(other)).toBe('QUEUED');
    expect(await waiting(monitor)).toBe(1);

    await expect(service.cancel(MONITOR_GROUP, 1)).resolves.toEqual({ cancelled: 1 });
    expect(await statusOf(other)).toBe('PENDING');
  });

  it('leaves alone a job that is running and one waiting for a retry', async () => {
    const [retrying, running] = [await newPage('QUEUED'), await newPage('QUEUED')];
    await ams.add(
      'evaluate-page',
      { pageId: retrying },
      { jobId: `ctx-${AMS}-page-${retrying}`, attempts: 3, backoff: 60_000 },
    );
    await addJob(ams, running);
    let first = true;
    let release!: () => void;
    const taken = new Promise<void>((resolve) => {
      const worker = new Worker(
        ams.name,
        async (job: Job) => {
          if (first) {
            first = false;
            throw new Error('engine failed');
          }
          resolve();
          await new Promise<void>((done) => (release = done));
          void worker.close();
          return job.id;
        },
        { connection },
      );
    });
    await taken;

    await expect(service.cancel(AMS_GROUP, 1)).resolves.toEqual({ cancelled: 0 });

    expect(await statusOf(retrying)).toBe('QUEUED');
    expect(await statusOf(running)).toBe('QUEUED');
    expect(await ams.getJobCountByTypes('delayed', 'active')).toBe(2);
    release();
  });

  it('keeps a page QUEUED while the other AMS queue still has a job for it', async () => {
    const page = await newPage('QUEUED');
    await addJob(ams, page);
    await addJob(quarterly, page);

    await service.cancel(AMS_GROUP, 1);

    expect(await statusOf(page)).toBe('QUEUED');
    await service.cancel(QUARTERLY, 1);
    expect(await statusOf(page)).toBe('PENDING');
  });

  it('records a cancelled global evaluation as failed', async () => {
    const run = await runs.open();

    await service.cancel(QUARTERLY, 1);

    const [saved] = await db.dataSource.query(
      'SELECT status, error_message FROM quarterly_evaluations_closure WHERE id = $1',
      [run.id],
    );
    expect(saved).toEqual({ status: 'FAILED', error_message: 'cancelada' });
  });

  describe('while the pages of a website are being distributed', () => {
    const extract = async (queue: Queue) => {
      const job = await amsDispatch.add('website', { contextId: AMS, websiteId });
      return () => new PrivatePageExtractorProcessor(queue as never, db.dataSource).process(job);
    };

    it('does not distribute a website asked for before the cancellation', async () => {
      const page = await newPage('PENDING');
      const run = await extract(ams);

      await service.cancel(AMS_GROUP, 1);
      await run();

      expect(await waiting(ams)).toBe(0);
      expect(await statusOf(page)).toBe('PENDING');
    });

    it('takes back a chunk that was being queued', async () => {
      const page = await newPage('PENDING');
      const addBulk = ams.addBulk.bind(ams);
      const spy = jest.spyOn(ams, 'addBulk').mockImplementationOnce(async (jobs) => {
        await service.cancel(AMS_GROUP, 1);
        return addBulk(jobs);
      });
      // A real worker: the extraction is active, so the cancellation cannot remove it
      const extractor = new PrivatePageExtractorProcessor(ams as never, db.dataSource);
      const worker = new Worker(amsDispatch.name, (job) => extractor.process(job), { connection });
      const finished = new Promise<string>((resolve) => {
        worker.on('completed', () => resolve('completed'));
        worker.on('failed', (_job, error) => resolve(error.message));
      });

      await amsDispatch.add('website', { contextId: AMS, websiteId });

      await expect(finished).resolves.toBe('completed');
      await worker.close();
      spy.mockRestore();
      expect(await waiting(ams)).toBe(0);
      expect(await statusOf(page)).toBe('PENDING');
    });

    it('distributes a website asked for after the cancellation', async () => {
      const page = await newPage('PENDING');
      await service.cancel(AMS_GROUP, 1);
      await new Promise((resolve) => setTimeout(resolve, 10));

      await (
        await extract(ams)
      )();

      expect(await waiting(ams)).toBe(1);
      expect(await statusOf(page)).toBe('QUEUED');
    });
  });

  describe('cancelling some targets', () => {
    const { DIRECTORY, INSTITUTION, TAGS, WEBSITE, PAGE } = EvaluationTriggerType;

    const newSite = async (institution = institutionId) =>
      (await createWebsite(db.dataSource, { institutionId: institution })).id;
    /** A QUEUED page of that website, with its job in the AMS queue. */
    const queuedPage = async (site: number, queue = ams, contextId = AMS) => {
      const { id } = await createPage(db.dataSource, { websiteId: site });
      await createPageContext(db.dataSource, { pageId: id, contextId });
      await db.dataSource.query('UPDATE page_contexts SET page_status = $1 WHERE page_id = $2', [
        'QUEUED',
        id,
      ]);
      await addJob(queue, id, contextId);
      return id;
    };
    const websiteJob = (site: number, queue = amsDispatch, contextId = AMS) =>
      queue.add('website', { websiteId: site }, { jobId: `ctx-${contextId}-website-${site}` });
    const hasJob = async (queue: Queue, kind: 'page' | 'website', id: number, contextId = AMS) =>
      !!(await queue.getJob(`ctx-${contextId}-${kind}-${id}`));

    it('cancels some pages and gives them back their status, and only those', async () => {
      const [cancelled, kept] = [await queuedPage(websiteId), await queuedPage(websiteId)];

      await expect(service.cancelTargets(AMS_GROUP, PAGE, [cancelled], 1)).resolves.toEqual({
        websites: 0,
        pages: 1,
        running: 0,
      });

      expect(await hasJob(ams, 'page', cancelled)).toBe(false);
      expect(await statusOf(cancelled)).toBe('PENDING');
      expect(await hasJob(ams, 'page', kept)).toBe(true);
      expect(await statusOf(kept)).toBe('QUEUED');
    });

    it('is safe to repeat, and ignores a page without a job', async () => {
      const page = await queuedPage(websiteId);
      await service.cancelTargets(AMS_GROUP, PAGE, [page], 1);

      await expect(service.cancelTargets(AMS_GROUP, PAGE, [page, 999], 1)).resolves.toEqual({
        websites: 0,
        pages: 0,
        running: 0,
      });
    });

    it('cancels a website: its job, and the jobs of its pages', async () => {
      const other = await newSite();
      const pages = [await queuedPage(websiteId), await queuedPage(websiteId)];
      const otherPage = await queuedPage(other);
      await websiteJob(websiteId);
      await websiteJob(other);

      await expect(service.cancelTargets(AMS_GROUP, WEBSITE, [websiteId], 1)).resolves.toEqual({
        websites: 1,
        pages: 2,
        running: 0,
      });

      expect(await hasJob(amsDispatch, 'website', websiteId)).toBe(false);
      expect(await statusOf(pages[0])).toBe('PENDING');
      expect(await statusOf(pages[1])).toBe('PENDING');
      expect(await hasJob(amsDispatch, 'website', other)).toBe(true);
      expect(await hasJob(ams, 'page', otherPage)).toBe(true);
      expect(await statusOf(otherPage)).toBe('QUEUED');
    });

    it('cancels the websites of an institution', async () => {
      const otherInstitution = (await createInstitution(db.dataSource)).id;
      const [mine, theirs] = [await newSite(), await newSite(otherInstitution)];
      await websiteJob(mine);
      await websiteJob(theirs);

      await expect(
        service.cancelTargets(AMS_GROUP, INSTITUTION, [otherInstitution], 1),
      ).resolves.toMatchObject({ websites: 1 });

      expect(await hasJob(amsDispatch, 'website', theirs)).toBe(false);
      expect(await hasJob(amsDispatch, 'website', mine)).toBe(true);
    });

    it('cancels the websites that have one of the tags', async () => {
      const [tagged, untagged] = [await newSite(), await newSite()];
      const tag = await createTag(db.dataSource);
      await createTagWebsite(db.dataSource, { tagId: tag.id, websiteId: tagged });
      await websiteJob(tagged);
      await websiteJob(untagged);

      await expect(service.cancelTargets(AMS_GROUP, TAGS, [tag.id], 1)).resolves.toMatchObject({
        websites: 1,
      });

      expect(await hasJob(amsDispatch, 'website', tagged)).toBe(false);
      expect(await hasJob(amsDispatch, 'website', untagged)).toBe(true);
    });

    it('cancels the websites of a directory, by its tag strategy', async () => {
      const [both, onlyFirst] = [await newSite(), await newSite()];
      const [first, second] = [await createTag(db.dataSource), await createTag(db.dataSource)];
      await createTagWebsite(db.dataSource, { tagId: first.id, websiteId: both });
      await createTagWebsite(db.dataSource, { tagId: second.id, websiteId: both });
      await createTagWebsite(db.dataSource, { tagId: first.id, websiteId: onlyFirst });
      const directory = async (strategy: 'UNION' | 'INTERSECTION') => {
        const { id } = await createDirectory(db.dataSource, { tagMatchingStrategy: strategy });
        await createDirectoryTags(db.dataSource, id, [first.id, second.id]);
        return id;
      };
      await websiteJob(both);
      await websiteJob(onlyFirst);

      await service.cancelTargets(AMS_GROUP, DIRECTORY, [await directory('INTERSECTION')], 1);
      expect(await hasJob(amsDispatch, 'website', both)).toBe(false);
      expect(await hasJob(amsDispatch, 'website', onlyFirst)).toBe(true);

      await service.cancelTargets(AMS_GROUP, DIRECTORY, [await directory('UNION')], 1);
      expect(await hasJob(amsDispatch, 'website', onlyFirst)).toBe(false);
    });

    it('leaves a job that a worker already took, and counts it', async () => {
      const [running, waitingPage] = [await queuedPage(websiteId), await queuedPage(websiteId)];
      let release!: () => void;
      const taken = new Promise<void>((resolve) => {
        const worker = new Worker(
          ams.name,
          async (job: Job) => {
            if (job.id !== `ctx-${AMS}-page-${running}`) return;
            resolve();
            await new Promise<void>((done) => (release = done));
            void worker.close();
          },
          { connection, concurrency: 1 },
        );
      });
      await taken;
      // Only the job that is not running may remain to be removed
      await ams.pause();

      await expect(
        service.cancelTargets(AMS_GROUP, WEBSITE, [websiteId], 1),
      ).resolves.toMatchObject({ pages: 1, running: 1 });

      expect(await statusOf(running)).toBe('QUEUED');
      expect(await statusOf(waitingPage)).toBe('PENDING');
      release();
      await ams.resume();
    });

    it('works on the Monitor queue, with its own context', async () => {
      const page = await queuedPage(websiteId, monitor, MONITOR);
      const amsPage = await queuedPage(websiteId);

      await expect(
        service.cancelTargets(MONITOR_GROUP, PAGE, [page, amsPage], 1),
      ).resolves.toMatchObject({ pages: 1 });

      expect(await statusOf(page)).toBe('PENDING');
      expect(await hasJob(ams, 'page', amsPage)).toBe(true);
    });
  });
});
