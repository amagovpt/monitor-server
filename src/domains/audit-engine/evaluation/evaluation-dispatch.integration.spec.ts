import { BadRequestException, ForbiddenException } from '@nestjs/common';

import { RoleSlug } from 'src/core/authentication/interfaces/types';
import { setupPostgres } from 'test/db/postgres-harness';
import { readFileSync } from 'fs';
import {
  AMS,
  createDirectory,
  createDirectoryTags,
  createInstitution,
  createPage,
  createPageContext,
  createTag,
  createTagWebsite,
  createWebsite,
  MONITOR,
} from 'test/factories';
import { QuarterlyEvaluationService } from './cron/evaluation.cron';
import {
  PrivatePageExtractorProcessor,
  QuarterlyPageExtractorProcessor,
} from './queue/processors/page-private.processor';
import { PublicPageExtractorProcessor } from './queue/processors/page-public.processor';
import {
  DirectoryEvaluationInitiationStrategy,
  GlobalEvaluationInitiationStrategy,
  InstitutionEvaluationInitiationStrategy,
  PageEvaluationInitiationStrategy,
  TagEvaluationInitiationStrategy,
} from './strategies/initiation';

/** Database queries of the initiation strategies and dispatchers. Queues and OpenFGA are mocked. */
describe('Evaluation dispatch (Postgres)', () => {
  const db = setupPostgres();
  const queue = {
    name: 'queue',
    addBulk: jest.fn(),
    getJobCountByTypes: jest.fn(),
  };
  const publicQueue = { ...queue, addBulk: jest.fn() };
  const runs = { open: jest.fn(), started: jest.fn(), failed: jest.fn() };
  const fga = { check: jest.fn(), filterAuthorizedIds: jest.fn() };
  const securityContext = (role = RoleSlug.ADMIN, contextId = AMS) =>
    ({ user: { id: 1, role_slug: role, context: { id: contextId } } }) as never;

  beforeAll(async () => {
    await db.dataSource.query(readFileSync('postgres/views/v_institution_websites.sql', 'utf8'));
    // In production these are the partitions of page_contexts
    await db.dataSource.query(
      `CREATE VIEW page_contexts_ams AS SELECT * FROM page_contexts WHERE context_id = ${AMS}`,
    );
    await db.dataSource.query(
      `CREATE VIEW page_contexts_monitor AS SELECT * FROM page_contexts WHERE context_id = ${MONITOR}`,
    );
  });

  let institutionId: number;
  let tagId: number;
  let active: number;
  let removed: number;

  beforeEach(async () => {
    jest.resetAllMocks();
    fga.check.mockResolvedValue(true);
    fga.filterAuthorizedIds.mockImplementation((_user, _type, ids) => Promise.resolve(ids));
    queue.getJobCountByTypes.mockResolvedValue(0);
    const enqueue = (jobs: unknown[]) => Promise.resolve(jobs);
    queue.addBulk.mockImplementation(enqueue);
    publicQueue.addBulk.mockImplementation(enqueue);

    await db.dataSource.query(
      'TRUNCATE websites, tags, directories, institutions RESTART IDENTITY CASCADE',
    );
    institutionId = (await createInstitution(db.dataSource)).id;
    tagId = (await createTag(db.dataSource)).id;
    active = await newWebsite();
    removed = await newWebsite(new Date());
  });

  const newWebsite = async (deletedAt?: Date, tag = tagId) => {
    const { id } = await createWebsite(db.dataSource, { institutionId, deletedAt });
    await createTagWebsite(db.dataSource, { tagId: tag, websiteId: id });
    return id;
  };
  const newPage = async (websiteId: number, contextId = AMS) => {
    const { id } = await createPage(db.dataSource, { websiteId });
    await createPageContext(db.dataSource, { pageId: id, contextId });
    return id;
  };
  const statusOf = async (pageId: number) =>
    (
      await db.dataSource.query('SELECT page_status FROM page_contexts WHERE page_id = $1', [
        pageId,
      ])
    ).map((r: { page_status: string }) => r.page_status);
  const queued = (key: 'websiteId' | 'pageId', mock = queue.addBulk): number[] =>
    mock.mock.calls.flatMap(([jobs]) =>
      (jobs as { data: Record<string, number> }[]).map((job) => job.data[key]),
    );

  describe('by website selection', () => {
    // The global evaluation only selects websites with AMS pages
    beforeEach(async () => {
      await newPage(active);
      await newPage(removed);
    });

    const global = () =>
      new GlobalEvaluationInitiationStrategy(
        {} as never,
        db.dataSource,
        fga as never,
        queue as never,
        runs as never,
      ).initiate(securityContext());
    const byTag = () =>
      new TagEvaluationInitiationStrategy(
        {} as never,
        db.dataSource,
        queue as never,
        fga as never,
      ).initiate(securityContext(), [tagId]);
    const byInstitution = () =>
      new InstitutionEvaluationInitiationStrategy(
        {} as never,
        fga as never,
        db.dataSource,
        queue as never,
      ).initiate(securityContext(), [institutionId]);
    const byDirectory = (...directoryIds: number[]) =>
      new DirectoryEvaluationInitiationStrategy(
        {} as never,
        db.dataSource,
        fga as never,
        queue as never,
      ).initiate(securityContext(), directoryIds);

    describe.each([
      ['global', global],
      ['tag', byTag],
      ['institution', byInstitution],
    ])('%s', (_name, initiate) => {
      it('queues the active website', async () => {
        await initiate();

        expect(queued('websiteId')).toContain(active);
      });

      it('does not queue soft-deleted websites', async () => {
        await initiate();

        expect(queued('websiteId')).not.toContain(removed);
      });

      it('is refused without the permission', async () => {
        fga.check.mockResolvedValue(false);

        await expect(initiate()).rejects.toThrow(ForbiddenException);
        expect(queue.addBulk).not.toHaveBeenCalled();
      });
    });

    describe('quarterly global evaluation', () => {
      const run = () =>
        new QuarterlyEvaluationService(
          { log: jest.fn(), error: jest.fn() } as never,
          new GlobalEvaluationInitiationStrategy(
            {} as never,
            db.dataSource,
            fga as never,
            queue as never,
            runs as never,
          ),
        ).handleQuarterlyCron();

      it('records the run, and its failure when the websites cannot be queued', async () => {
        await run();
        expect(runs.started).toHaveBeenCalledWith(undefined, 1);

        queue.addBulk.mockRejectedValue(new Error('redis down'));
        await run();
        expect(runs.failed).toHaveBeenCalledWith(undefined, 'redis down');
      });

      it('queues, without a user, the websites with AMS pages', async () => {
        await newPage(await newWebsite(), MONITOR);
        await newWebsite();

        await run();

        expect(queued('websiteId')).toEqual([active]);
        expect(queue.addBulk.mock.calls[0][0][0].data).toEqual({
          contextId: AMS,
          websiteId: active,
          userId: undefined,
        });
        expect(fga.check).not.toHaveBeenCalled();
      });

      it.each(['deleted_at', 'archived_at'])(
        'skips a website whose pages all have %s',
        async (column) => {
          await db.dataSource.query(`UPDATE pages SET ${column} = CURRENT_TIMESTAMP`);

          await run();

          expect(queued('websiteId')).toEqual([]);
        },
      );
    });

    it('uses the AMS pages in a global evaluation, whatever the context of the user', async () => {
      await new GlobalEvaluationInitiationStrategy(
        {} as never,
        db.dataSource,
        fga as never,
        queue as never,
        runs as never,
      ).initiate(securityContext(RoleSlug.ADMIN, MONITOR));

      expect(queue.addBulk.mock.calls[0][0][0].data).toMatchObject({ contextId: AMS, userId: 1 });
    });

    describe('directory', () => {
      let first: number;
      let second: number;
      let onlySecond: number;
      let both: number;

      const directory = async (tag: number) => {
        const { id } = await createDirectory(db.dataSource);
        await createDirectoryTags(db.dataSource, id, [tag]);
        return id;
      };

      /** The second directory has its own website and shares another with the first. */
      beforeEach(async () => {
        const otherTag = (await createTag(db.dataSource)).id;
        first = await directory(tagId);
        second = await directory(otherTag);
        onlySecond = await newWebsite(undefined, otherTag);
        both = await newWebsite(undefined, otherTag);
        await createTagWebsite(db.dataSource, { tagId, websiteId: both });
      });

      const sorted = () => queued('websiteId').sort((a, b) => a - b);

      it('queues the websites of the requested directory only', async () => {
        await byDirectory(second);

        expect(sorted()).toEqual([onlySecond, both]);
      });

      it('queues each website of several directories once, without removed ones', async () => {
        await byDirectory(first, second);

        expect(sorted()).toEqual([active, onlySecond, both]);
      });

      it('queues nothing for an unknown directory', async () => {
        await byDirectory(999999);

        expect(queued('websiteId')).toEqual([]);
      });
    });
  });

  describe('by page', () => {
    const initiate = (ids: number[], role = RoleSlug.ADMIN, contextId = AMS) =>
      new PageEvaluationInitiationStrategy(
        {} as never,
        db.dataSource,
        fga as never,
        publicQueue as never,
        queue as never,
      ).initiate(securityContext(role, contextId), ids);

    it('queues the pages of the context and marks them as queued', async () => {
      const page = await newPage(active, AMS);
      const otherContext = await newPage(active, MONITOR);

      await initiate([page, otherContext]);

      expect(queued('pageId')).toEqual([page]);
      expect(await statusOf(page)).toEqual(['QUEUED']);
      expect(await statusOf(otherContext)).toEqual(['PENDING']);
    });

    it('uses the public queue for a monitor and does not queue a page twice', async () => {
      const page = await newPage(active, MONITOR);

      await initiate([page], RoleSlug.MONITOR, MONITOR);
      await initiate([page], RoleSlug.MONITOR, MONITOR);

      expect(queued('pageId', publicQueue.addBulk)).toEqual([page]);
      expect(queue.addBulk).not.toHaveBeenCalled();
    });

    it('rejects unknown pages and unauthorized websites', async () => {
      const page = await newPage(active);
      fga.filterAuthorizedIds.mockResolvedValue([]);

      await expect(initiate([999999])).rejects.toThrow(BadRequestException);
      await expect(initiate([page])).rejects.toThrow(ForbiddenException);
    });

    // BUG: deleted and archived pages are queued
    it.failing.each(['deleted_at', 'archived_at'])('skips a page with %s', async (column) => {
      const page = await newPage(active);
      await db.dataSource.query(`UPDATE pages SET ${column} = CURRENT_TIMESTAMP`);

      await initiate([page]);

      expect(queued('pageId')).toEqual([]);
    });
  });

  describe.each([
    ['private', PrivatePageExtractorProcessor, AMS],
    ['quarterly', QuarterlyPageExtractorProcessor, AMS],
    ['public', PublicPageExtractorProcessor, MONITOR],
  ] as const)('%s page dispatcher', (_name, Processor, contextId) => {
    const run = (websiteId: number) =>
      new Processor(queue as never, db.dataSource).process({
        data: { contextId, websiteId, userId: 1 },
        updateData: jest.fn(),
        updateProgress: jest.fn(),
      } as never);

    it('queues the pages of the website and marks them as queued', async () => {
      const page = await newPage(active, contextId);
      await newPage(await newWebsite(), contextId);

      await run(active);

      expect(queued('pageId')).toEqual([page]);
      expect(await statusOf(page)).toEqual(['QUEUED']);
    });

    it('queues nothing for a soft-deleted website', async () => {
      await newPage(removed, contextId);

      await run(removed);

      expect(queued('pageId')).toEqual([]);
    });

    it.each(['deleted_at', 'archived_at'])('skips a page with %s', async (column) => {
      await newPage(active, contextId);
      await db.dataSource.query(`UPDATE pages SET ${column} = CURRENT_TIMESTAMP`);

      await run(active);

      expect(queued('pageId')).toEqual([]);
    });
  });
});
