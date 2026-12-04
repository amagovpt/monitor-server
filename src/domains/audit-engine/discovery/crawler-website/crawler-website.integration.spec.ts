import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { AuthenticatedUser, RoleSlug } from 'src/core/authentication/interfaces/types';
import { Page } from 'src/domains/inventory/page/page.entity';
import { Website } from 'src/domains/inventory/website/website.entity';
import { setupPostgres } from 'test/db/postgres-harness';
import {
  AMS,
  buildAuthenticatedUser,
  createCrawlerContext,
  createCrawlerPage,
  createCrawlerWebsite,
  createTag,
  createTagWebsite,
  createUser,
  createWebsite,
  MONITOR,
} from 'test/factories';
import { CrawlerWebsiteRepository } from './crawler-website.repository';
import { CrawlerWebsiteService } from './crawler-website.service';
import { CrawlerContext } from './entities/contexts-crawler.entity';
import { CrawlerWebsite } from './entities/crawler-website.entity';

describe('Crawler (Postgres)', () => {
  const db = setupPostgres();
  const queue = { addBulk: jest.fn() };
  const fga = { filterAuthorizedIds: jest.fn() };

  let admin: AuthenticatedUser;
  let active: Website;
  let removed: Website;

  beforeAll(async () => {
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
    const crawlOf = async (websiteId: number, contextId = AMS) => {
      const { id } = await createCrawlerWebsite(db.dataSource, { websiteId });
      await createCrawlerContext(db.dataSource, { crawlerId: id, contextId });
      await createCrawlerPage(db.dataSource, { crawlerWebsiteId: id });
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

  it('refuses to crawl when all the given websites are removed', async () => {
    fga.filterAuthorizedIds.mockResolvedValue([removed.id]);

    await expect(service().crawlWebsites({ user: admin }, [removed.id])).rejects.toThrow(
      BadRequestException,
    );

    expect(await crawledWebsiteIds()).toEqual([]);
    expect(queue.addBulk).not.toHaveBeenCalled();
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
