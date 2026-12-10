import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';

import { AuthenticatedUser, RoleSlug } from 'src/core/authentication/interfaces/types';
import { BASE_CONTEXT_CONFIG_TOKEN } from 'src/common/repositories/base-context';
import { AppLoggerService } from 'src/core/app-logger/app-logger.service';
import { FgaService } from 'src/core/authorization/fga.service';
import { Page } from 'src/domains/inventory/page/page.entity';
import { PageRepository } from 'src/domains/inventory/page/page.repository';
import { PageService } from 'src/domains/inventory/page/page.service';
import { Website } from 'src/domains/inventory/website/website.entity';
import { setupPostgres } from 'test/db/postgres-harness';
import { findPageContextIds } from 'test/db/queries';
import {
  AMS,
  buildAuthenticatedUser,
  createCrawlerContext,
  createCrawlerPage,
  createCrawlerWebsite,
  createPageContext,
  createTag,
  createTagWebsite,
  createUser,
  createWebsite,
  MONITOR,
} from 'test/factories';
import { CrawlerWebsiteRepository } from './crawler-website.repository';
import { CrawlerWebsiteService } from './crawler-website.service';
import { CrawlerContext } from './entities/contexts-crawler.entity';
import { CrawlerStatus, CrawlerWebsite } from './entities/crawler-website.entity';
import { CrawlPublicWorker } from './processors/crawler-public.processor';

describe('Crawler (Postgres)', () => {
  const db = setupPostgres();
  const queue = { addBulk: jest.fn(), getJob: jest.fn() };
  const fga = { filterAuthorizedIds: jest.fn() };

  let admin: AuthenticatedUser;
  let active: Website;
  let removed: Website;
  let pages: TestingModule;

  afterAll(() => pages?.close());

  beforeAll(async () => {
    // The real page import, as PageModule wires it
    pages = await Test.createTestingModule({
      providers: [
        PageService,
        PageRepository,
        { provide: FgaService, useValue: fga },
        { provide: getRepositoryToken(Page), useValue: db.dataSource.getRepository(Page) },
        { provide: getRepositoryToken(Website), useValue: db.dataSource.getRepository(Website) },
        { provide: AppLoggerService, useValue: {} },
        { provide: ConfigService, useValue: new ConfigService() },
        {
          provide: BASE_CONTEXT_CONFIG_TOKEN,
          useValue: {
            mainTable: { table: 'pages', alias: 'p', pk: 'id', fk: 'page_id' },
            contextTable: { table: 'page_contexts', alias: 'pc', pk: 'id', fk: 'page_id' },
            hasHelperTable: false,
          },
        },
      ],
    }).compile();
    admin = buildAuthenticatedUser(await createUser(db.dataSource), RoleSlug.ADMIN, AMS);
  });

  beforeEach(async () => {
    jest.resetAllMocks();
    await db.dataSource.query('TRUNCATE websites, tags CASCADE');
    active = await createWebsite(db.dataSource);
    removed = await createWebsite(db.dataSource, { deletedAt: new Date() });
  });

  const service = () => {
    const logger = { setContext() {}, log() {}, error() {}, warn() {}, debug() {} };
    const repository = new CrawlerWebsiteRepository(
      db.dataSource.getRepository(CrawlerWebsite),
      logger as never,
      new ConfigService(),
      {} as never,
    );
    return new CrawlerWebsiteService(
      repository,
      db.dataSource.getRepository(Website),
      { emit: jest.fn() } as never,
      fga as never,
      pages.get(PageService),
      queue as never,
      queue as never,
    );
  };
  const crawledWebsiteIds = async () =>
    (await db.dataSource.getRepository(CrawlerWebsite).find()).map((c) => c.websiteId);

  it('records each crawl in the context of the user', async () => {
    fga.filterAuthorizedIds.mockResolvedValue([active.id]);

    await service().crawlWebsites({ user: admin }, [active.id]);

    const [crawl] = await db.dataSource.getRepository(CrawlerWebsite).find();
    expect(await db.dataSource.getRepository(CrawlerContext).find()).toMatchObject([
      { crawlerId: crawl.id, contextId: AMS },
    ]);
    expect(queue.addBulk).toHaveBeenCalled();
  });

  it('crawls only the active websites of a tag', async () => {
    const { id: tagId } = await createTag(db.dataSource);
    await createTagWebsite(db.dataSource, { tagId, websiteId: active.id });
    await createTagWebsite(db.dataSource, { tagId, websiteId: removed.id });

    await service().crawlWebsitesTags({ user: admin }, [tagId]);

    expect(await crawledWebsiteIds()).toEqual([active.id]);
  });

  it('crawls only the active websites among the given ones', async () => {
    fga.filterAuthorizedIds.mockResolvedValue([active.id, removed.id]);

    await service().crawlWebsites({ user: admin }, [active.id, removed.id]);

    expect(await crawledWebsiteIds()).toEqual([active.id]);
  });

  // The events sent to the client take the website from the job
  it.each(['by id', 'by tag'])('sends the website in the jobs of a crawl %s', async (mode) => {
    const { id: tagId } = await createTag(db.dataSource);
    await createTagWebsite(db.dataSource, { tagId, websiteId: active.id });
    fga.filterAuthorizedIds.mockResolvedValue([active.id]);

    if (mode === 'by id') await service().crawlWebsites({ user: admin }, [active.id]);
    else await service().crawlWebsitesTags({ user: admin }, [tagId]);

    const [[jobs]] = queue.addBulk.mock.calls;
    expect(jobs).toMatchObject([{ data: { websiteId: active.id, baseUrl: active.baseUrl } }]);
  });

  describe('importing crawled pages', () => {
    const foundUrl = (baseUrl: string) => new URL('/found', baseUrl).toString();
    const crawlOf = async (websiteId: number, contextId = AMS) => {
      const { id } = await createCrawlerWebsite(db.dataSource, { websiteId });
      await createCrawlerContext(db.dataSource, { crawlerId: id, contextId });
      const { baseUrl } = await db.dataSource.getRepository(Website).findOneByOrFail({
        id: websiteId,
      });
      await createCrawlerPage(db.dataSource, { crawlerWebsiteId: id, url: foundUrl(baseUrl) });
      return id;
    };
    const importCrawls = (ids: number[]) => service().importCrawlers({ user: admin }, ids);
    const websitesWithPages = async () =>
      (await db.dataSource.getRepository(Page).find()).map((p) => p.websiteId);

    it('does not import pages into a website removed after the crawl', async () => {
      fga.filterAuthorizedIds.mockResolvedValue([active.id, removed.id]);
      const ids = [await crawlOf(active.id), await crawlOf(removed.id)];

      await importCrawls(ids);

      expect(await websitesWithPages()).toEqual([active.id]);
    });

    it('imports only into websites the user may edit, from the context of the user', async () => {
      const other = await createWebsite(db.dataSource);
      const monitorOnly = await createWebsite(db.dataSource);
      fga.filterAuthorizedIds.mockResolvedValue([active.id, monitorOnly.id]);
      const ids = [
        await crawlOf(active.id),
        await crawlOf(other.id),
        await crawlOf(monitorOnly.id, MONITOR),
      ];

      await importCrawls(ids);

      expect(await websitesWithPages()).toEqual([active.id]);
    });

    describe('a page that already exists', () => {
      let crawlId: number;

      beforeEach(async () => {
        fga.filterAuthorizedIds.mockResolvedValue([active.id]);
        crawlId = await crawlOf(active.id, MONITOR);
      });

      const importAsMonitor = () =>
        service().importCrawlers(
          { user: { ...admin, role_slug: RoleSlug.MONITOR, context: { id: MONITOR } } as never },
          [crawlId],
        );

      /** The crawled page, saved beforehand with the same hash the import computes. */
      async function existing(contextId: number, deletedAt?: Date) {
        await importAsMonitor();
        const page = await db.dataSource.getRepository(Page).findOneByOrFail({});
        await db.dataSource.query('DELETE FROM page_contexts');
        await createPageContext(db.dataSource, { pageId: page.id, contextId });
        if (deletedAt) {
          await db.dataSource.query('DELETE FROM page_contexts');
          await db.dataSource.getRepository(Page).update(page.id, { deletedAt });
        }
        return page.id;
      }

      const contextsOf = async (pageId: number) =>
        (await findPageContextIds(db.dataSource, pageId)).sort();
      const pageCount = () => db.dataSource.getRepository(Page).count();

      it('in AMS only gets the monitor context too', async () => {
        const pageId = await existing(AMS);

        await importAsMonitor();

        expect(await contextsOf(pageId)).toEqual([AMS, MONITOR].sort());
        expect(await pageCount()).toBe(1);
      });

      it('soft-deleted is restored and gets the context', async () => {
        const pageId = await existing(MONITOR, new Date());

        await importAsMonitor();

        const page = await db.dataSource.getRepository(Page).findOneByOrFail({ id: pageId });
        expect(page.deletedAt).toBeNull();
        expect(await contextsOf(pageId)).toEqual([MONITOR]);
      });

      it('in the context already keeps its status', async () => {
        const pageId = await existing(MONITOR);
        await db.dataSource.query(`UPDATE page_contexts SET page_status = 'EVALUATED'`);

        await importAsMonitor();

        const [row] = await db.dataSource.query('SELECT page_status FROM page_contexts');
        expect(row.page_status).toBe('EVALUATED');
        expect(await contextsOf(pageId)).toEqual([MONITOR]);
      });
    });

    it('creates new pages with their author, skipping other origins', async () => {
      fga.filterAuthorizedIds.mockResolvedValue([active.id]);
      const id = await crawlOf(active.id);
      await createCrawlerPage(db.dataSource, {
        crawlerWebsiteId: id,
        url: 'https://elsewhere.example/x',
      });

      await importCrawls([id]);

      expect(await db.dataSource.getRepository(Page).find()).toMatchObject([
        { url: foundUrl(active.baseUrl), createdById: admin.id },
      ]);
    });

    it('does nothing without crawls', async () => {
      await importCrawls([]);

      expect(fga.filterAuthorizedIds).not.toHaveBeenCalled();
    });

    it('is refused without access to any of the crawls', async () => {
      fga.filterAuthorizedIds.mockResolvedValue([]);
      const id = await crawlOf(active.id);

      await expect(importCrawls([id])).rejects.toThrow(ForbiddenException);

      expect(await websitesWithPages()).toEqual([]);
    });
  });

  describe('while an earlier crawl is unfinished', () => {
    const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);
    const earlier = async (data: Partial<CrawlerWebsite>, contextId = AMS) => {
      const { id } = await createCrawlerWebsite(db.dataSource, { websiteId: active.id, ...data });
      await createCrawlerContext(db.dataSource, { crawlerId: id, contextId });
      return id;
    };
    const crawl = () => service().crawlWebsites({ user: admin }, [active.id]);
    const statuses = async () =>
      (await db.dataSource.getRepository(CrawlerWebsite).find({ order: { id: 'ASC' } })).map(
        (c) => c.status,
      );

    beforeEach(() => fga.filterAuthorizedIds.mockResolvedValue([active.id]));

    it('does nothing while its job is in the queue, however old', async () => {
      await earlier({ status: CrawlerStatus.PROCESSING, startedAt: minutesAgo(60) });
      queue.getJob.mockResolvedValue({ id: `crawl-job-${active.id}` });

      await crawl();

      expect(queue.getJob).toHaveBeenCalledWith(`crawl-job-${active.id}`);
      expect(await statuses()).toEqual([CrawlerStatus.PROCESSING]);
      expect(queue.addBulk).not.toHaveBeenCalled();
    });

    it('does nothing if it started less than 10 minutes ago', async () => {
      await earlier({ status: CrawlerStatus.PROCESSING, startedAt: minutesAgo(9) });

      await crawl();

      expect(await statuses()).toEqual([CrawlerStatus.PROCESSING]);
      expect(queue.addBulk).not.toHaveBeenCalled();
    });

    it.each([
      ['stuck for 11 minutes', { status: CrawlerStatus.PROCESSING, startedAt: minutesAgo(11) }],
      ['pending without a job', { status: CrawlerStatus.PENDING }],
    ])('replaces one %s', async (_case, data) => {
      await earlier(data);

      await crawl();

      expect(await statuses()).toEqual([CrawlerStatus.FAILED, CrawlerStatus.PENDING]);
      expect(queue.addBulk).toHaveBeenCalled();
    });

    it.each([CrawlerStatus.COMPLETED, CrawlerStatus.FAILED])(
      'leaves a %s one as it is',
      async (status) => {
        await earlier({ status });

        await crawl();

        expect(await statuses()).toEqual([status, CrawlerStatus.PENDING]);
      },
    );

    it('ignores the crawls of another context', async () => {
      await earlier({ status: CrawlerStatus.PROCESSING, startedAt: new Date() }, MONITOR);

      await crawl();

      expect(await statuses()).toEqual([CrawlerStatus.PROCESSING, CrawlerStatus.PENDING]);
    });

    it('still crawls the other websites of the request', async () => {
      const other = await createWebsite(db.dataSource);
      await earlier({ status: CrawlerStatus.PROCESSING, startedAt: new Date() });
      fga.filterAuthorizedIds.mockResolvedValue([active.id, other.id]);

      await service().crawlWebsites({ user: admin }, [active.id, other.id]);

      const [[jobs]] = queue.addBulk.mock.calls;
      expect(jobs).toMatchObject([{ data: { websiteId: other.id } }]);
    });
  });

  describe('public worker', () => {
    const handler = { execute: jest.fn() };
    const dlq = { add: jest.fn() };
    const sse = { notifyUser: jest.fn(), broadcastToGroups: jest.fn() };
    const worker = () =>
      new CrawlPublicWorker(
        handler as never,
        dlq as never,
        db.dataSource.getRepository(CrawlerWebsite),
        sse as never,
      );
    let crawlerId: number;
    // BullMQ only sets finishedOn when the job will not run again
    const job = (attemptsMade = 0, finishedOn?: number) =>
      ({
        data: { crawlerId, websiteId: active.id, baseUrl: active.baseUrl, userId: 7 },
        opts: { attempts: 3 },
        attemptsMade,
        finishedOn,
      }) as never;
    const current = () =>
      db.dataSource.getRepository(CrawlerWebsite).findOneByOrFail({ id: crawlerId });

    beforeEach(async () => {
      ({ id: crawlerId } = await createCrawlerWebsite(db.dataSource, { websiteId: active.id }));
    });

    it('marks the crawl as processing when it starts', async () => {
      await worker().process(job());

      expect(await current()).toMatchObject({
        status: CrawlerStatus.PROCESSING,
        startedAt: expect.any(Date),
      });
    });

    it('says nothing about an attempt that will be retried', async () => {
      await worker().onFailed(job(1), new Error('blocked'));

      expect(dlq.add).not.toHaveBeenCalled();
      expect(sse.notifyUser).not.toHaveBeenCalled();
    });

    it('marks the crawl as failed after the last attempt', async () => {
      await worker().onFailed(job(3, Date.now()), new Error('blocked'));

      expect((await current()).status).toBe(CrawlerStatus.FAILED);
      expect(dlq.add).toHaveBeenCalled();
      expect(sse.notifyUser).toHaveBeenCalledWith(
        7,
        'crawler:failed',
        expect.objectContaining({ crawlerId }),
      );
      expect(sse.broadcastToGroups).not.toHaveBeenCalled();
    });
  });

  it('refuses to crawl when all the given websites are removed', async () => {
    fga.filterAuthorizedIds.mockResolvedValue([removed.id]);

    await expect(service().crawlWebsites({ user: admin }, [removed.id])).rejects.toThrow(
      BadRequestException,
    );

    expect(await crawledWebsiteIds()).toEqual([]);
    expect(queue.addBulk).not.toHaveBeenCalled();
  });

  describe('saving crawls', () => {
    it('saves each crawl with the context of who asked for it', async () => {
      const logger = { setContext() {}, log() {}, error() {}, warn() {}, debug() {} };
      const repository = new CrawlerWebsiteRepository(
        db.dataSource.getRepository(CrawlerWebsite),
        logger as never,
        new ConfigService(),
        {} as never,
      );
      const crawl = db.dataSource
        .getRepository(CrawlerWebsite)
        .create({ websiteId: active.id, baseUrl: active.baseUrl });

      const [saved] = await repository.saveManyCrawlWebsites([crawl], { user: admin });

      const links = await db.dataSource
        .getRepository(CrawlerContext)
        .findBy({ crawlerId: saved.id });
      expect(links).toEqual([{ crawlerId: saved.id, contextId: AMS }]);
    });
  });

  describe('removing crawls', () => {
    let other: Website;

    const crawlIn = async (contextId: number, websiteId = active.id) => {
      const { id } = await createCrawlerWebsite(db.dataSource, { websiteId });
      await createCrawlerContext(db.dataSource, { crawlerId: id, contextId });
      return id;
    };
    const remove = (ids: number[]) => service().deleteMany({ user: admin }, ids);
    const left = async () =>
      (await db.dataSource.getRepository(CrawlerWebsite).find({ order: { id: 'ASC' } })).map(
        (crawl) => crawl.id,
      );

    beforeEach(async () => {
      other = await createWebsite(db.dataSource);
    });

    it('removes only the crawls of the context of the user', async () => {
      fga.filterAuthorizedIds.mockResolvedValue([active.id]);
      const ams = await crawlIn(AMS);
      const monitor = await crawlIn(MONITOR);

      await remove([ams, monitor]);

      expect(await left()).toEqual([monitor]);
    });

    it('removes only the crawls of websites the user may edit', async () => {
      fga.filterAuthorizedIds.mockResolvedValue([active.id]);
      const allowed = await crawlIn(AMS);
      const denied = await crawlIn(AMS, other.id);

      await remove([allowed, denied]);

      expect(await left()).toEqual([denied]);
      expect(fga.filterAuthorizedIds).toHaveBeenCalledWith(
        `user:${admin.id}`,
        'website',
        expect.arrayContaining([active.id, other.id]),
        ['can_manage', 'can_edit'],
      );
    });

    it.each([
      ['a website the user may not edit', AMS],
      ['another context', MONITOR],
    ])('is refused for a crawl of %s', async (_case, contextId) => {
      fga.filterAuthorizedIds.mockImplementation((_user, _type, ids: number[]) =>
        Promise.resolve(contextId === AMS ? [] : ids),
      );
      const id = await crawlIn(contextId);

      await expect(remove([id])).rejects.toThrow(ForbiddenException);

      expect(await left()).toEqual([id]);
    });
  });
});
