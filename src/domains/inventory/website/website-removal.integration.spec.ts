import { readFileSync } from 'fs';

import { AuthenticatedUser, RoleSlug } from 'src/core/authentication/interfaces/types';
import { TeamWebsites } from 'src/domains/allocations/relations/team-websites/team-websites.entity';
import { UserWebsite } from 'src/domains/allocations/relations/user-websites/user-websites.entity';
import {
  AMS,
  buildAuthenticatedUser,
  createDirectory,
  createDirectoryTags,
  createEvaluation,
  createPage,
  createPageContext,
  createTag,
  createTagWebsite,
  createTeam,
  createTeamWebsite,
  createUser,
  createUserWebsite,
  createWebsite,
  createCrawlerContext,
  createCrawlerPage,
  createCrawlerWebsite,
  MONITOR,
} from 'test/factories';
import { setupWebsiteHarness } from 'test/harnesses/website.test-harness';
import { CreateWebsiteDto } from './dto/create-website.dto';

describe('Websites: removal and restore (Postgres)', () => {
  const h = setupWebsiteHarness();
  const baseUrl = 'https://removed.test';

  let admin: AuthenticatedUser;
  let websiteId: number;
  let pages: { ams: number; monitor: number; both: number; removedBefore: number };

  beforeAll(async () => {
    admin = buildAuthenticatedUser(await createUser(h.dataSource), RoleSlug.ADMIN, AMS);
    await h.dataSource.query(readFileSync('postgres/views/v_institution_websites.sql', 'utf8'));
  });

  const newPage = async (contexts: number[], deletedAt?: Date) => {
    const { id } = await createPage(h.dataSource, { websiteId, deletedAt });
    for (const contextId of contexts) {
      await createPageContext(h.dataSource, { pageId: id, contextId });
    }
    return id;
  };

  /** A website shared by a user and a team, with a tag in a directory. */
  beforeEach(async () => {
    websiteId = (await createWebsite(h.dataSource, { baseUrl })).id;
    pages = {
      ams: await newPage([AMS]),
      monitor: await newPage([MONITOR]),
      both: await newPage([AMS, MONITOR]),
      removedBefore: await newPage([AMS], new Date('2025-01-01T00:00:00Z')),
    };
    const { id: userId } = await createUser(h.dataSource);
    await createUserWebsite(h.dataSource, { userId, websiteId });
    const { id: teamId } = await createTeam(h.dataSource);
    await createTeamWebsite(h.dataSource, { teamId, websiteId });
    const { id: tagId } = await createTag(h.dataSource);
    await createTagWebsite(h.dataSource, { tagId, websiteId });
    const { id: directoryId } = await createDirectory(h.dataSource);
    await createDirectoryTags(h.dataSource, directoryId, [tagId]);
  });

  const remove = () => h.service.delete([websiteId], { user: admin });

  const newCrawl = async (ofWebsite: number) => {
    const { id } = await createCrawlerWebsite(h.dataSource, { websiteId: ofWebsite });
    await createCrawlerContext(h.dataSource, { crawlerId: id, contextId: AMS });
    await createCrawlerPage(h.dataSource, { crawlerWebsiteId: id });
    return id;
  };
  /** Website id of each crawl, and how many pages and contexts of crawls exist */
  const crawls = async () => {
    const [counts] = await h.dataSource.query(
      `SELECT ARRAY(SELECT website_id FROM crawler_websites) AS websites,
              (SELECT count(*)::int FROM crawler_pages) AS pages,
              (SELECT count(*)::int FROM crawler_websites_contexts) AS contexts`,
    );
    return counts;
  };
  const restore = () =>
    h.service.createWebsite({ title: 'Back', baseUrl } as CreateWebsiteDto, { user: admin });

  const pageContexts = async () => {
    const rows: { page_id: number; context_id: number }[] = await h.dataSource.query(
      'SELECT page_id, context_id FROM page_contexts ORDER BY page_id, context_id',
    );
    return rows.map((r) => [r.page_id, r.context_id]);
  };
  const assignments = async () => [
    await h.dataSource.getRepository(UserWebsite).countBy({ websiteId }),
    await h.dataSource.getRepository(TeamWebsites).countBy({ websiteId }),
  ];
  const activePages = async () => {
    const rows: { id: number }[] = await h.dataSource.query(
      'SELECT id FROM pages WHERE website_id = $1 AND deleted_at IS NULL ORDER BY id',
      [websiteId],
    );
    return rows.map((r) => r.id);
  };

  describe('with evaluations (soft delete)', () => {
    beforeEach(() => createEvaluation(h.dataSource, { pageId: pages.both, score: '5.0' }));

    it('removes the users and teams of the website', async () => {
      await remove();

      expect(await assignments()).toEqual([0, 0]);
    });

    it('keeps the contexts of the website and of each page', async () => {
      const before = { website: await h.contextsOf(websiteId), pages: await pageContexts() };

      await remove();

      expect({ website: await h.contextsOf(websiteId), pages: await pageContexts() }).toEqual(
        before,
      );
    });

    it('restores the pages removed with the website, and only those', async () => {
      await remove();

      await restore();

      expect(await activePages()).toEqual([pages.ams, pages.monitor, pages.both]);
      expect(await h.pageRow(pages.monitor)).toMatchObject({ deleted_by_id: null });
    });

    it('restores the page contexts, but not the users and teams', async () => {
      const before = await pageContexts();
      await remove();

      await restore();

      expect(await pageContexts()).toEqual(before);
      expect(await assignments()).toEqual([0, 0]);
    });

    it.each(['v_directory_websites', 'v_institution_websites'])(
      'is left out of %s until it is restored',
      async (view) => {
        const listed = async (): Promise<number[]> => {
          const column = view === 'v_directory_websites' ? 'UNNEST(website_ids)' : 'website_id';
          const rows: { id: number }[] = await h.dataSource.query(
            `SELECT ${column} AS id FROM ${view}`,
          );
          return rows.map((r) => r.id);
        };
        expect(await listed()).toEqual([websiteId]);

        await remove();
        expect(await listed()).toEqual([]);

        await restore();
        expect(await listed()).toEqual([websiteId]);
      },
    );
  });

  it.each([
    ['soft', true],
    ['hard', false],
  ])('removes only its crawls on %s delete', async (_kind, evaluated) => {
    await h.dataSource.query('TRUNCATE crawler_websites CASCADE');
    if (evaluated) await createEvaluation(h.dataSource, { pageId: pages.ams });
    const other = (await createWebsite(h.dataSource)).id;
    await newCrawl(websiteId);
    await newCrawl(other);

    await remove();

    expect(await crawls()).toEqual({ websites: [other], pages: 1, contexts: 1 });
  });

  describe('without evaluations (hard delete)', () => {
    it('removes the website with its users and teams', async () => {
      await remove();

      expect(await h.websiteRow(websiteId)).toBeUndefined();
      expect(await assignments()).toEqual([0, 0]);
    });
  });
});
