import { NotFoundException } from '@nestjs/common';

import { AuthenticatedUser, RoleSlug } from 'src/core/authentication/interfaces/types';
import { TagMatchingStrategyType } from '../directory/directory.entity';
import { ContextEnum } from '../context/context.enum';
import { Page } from '../page/page.entity';
import { WebsiteQueryRequestDTO } from './dto/request/query/website-query-request.dto';
import {
  AMS,
  buildAuthenticatedUser,
  createDirectory,
  createDirectoryTags,
  createEvaluation,
  createInstitution,
  createPage,
  createTag,
  createTagWebsite,
  createTeam,
  createTeamMember,
  createTeamWebsite,
  createUser,
  createUserWebsite,
  createWebsite,
  MONITOR,
  WebsiteData,
} from 'test/factories';
import { setupWebsiteHarness } from 'test/harnesses/website.test-harness';

describe('Websites: reading (Postgres)', () => {
  const h = setupWebsiteHarness();

  const actor = async (role: RoleSlug, contextId: number) =>
    buildAuthenticatedUser(await createUser(h.dataSource), role, contextId);
  const newWebsite = async (data?: WebsiteData) => (await createWebsite(h.dataSource, data)).id;
  /** With a score, the page also gets an evaluation. */
  const newPage = async (websiteId: number, score?: string, data: Partial<Page> = {}) => {
    const { id } = await createPage(h.dataSource, { websiteId, ...data });
    if (score) await createEvaluation(h.dataSource, { pageId: id, score });
    return id;
  };
  const newTag = async () => (await createTag(h.dataSource)).id;
  const newInstitution = async () => (await createInstitution(h.dataSource)).id;

  let admin: AuthenticatedUser;
  let monitor: AuthenticatedUser;

  beforeAll(async () => {
    admin = await actor(RoleSlug.ADMIN, AMS);
    monitor = await actor(RoleSlug.MONITOR, MONITOR);
  });

  const list = (query: object = {}, user = admin, contexts: ContextEnum[] = []) =>
    h.service.findMany(query as WebsiteQueryRequestDTO, contexts, { user });
  const ids = async (...args: Parameters<typeof list>) =>
    (await list(...args)).data.map((w) => w.id);

  describe('visibility', () => {
    it('lists for an admin the AMS websites, ordered by id', async () => {
      const first = await newWebsite({ contexts: [AMS] });
      await newWebsite({ contexts: [MONITOR] });
      const second = await newWebsite({ contexts: [AMS, MONITOR] });

      expect(await ids()).toEqual([first, second]);
    });

    it('lists for a monitor only the websites assigned to them or to their team', async () => {
      const teamMonitor = await actor(RoleSlug.MONITOR, MONITOR);
      const outsider = await actor(RoleSlug.MONITOR, MONITOR);
      const teamId = (await createTeam(h.dataSource)).id;
      await createTeamMember(h.dataSource, { teamId, userId: teamMonitor.id });
      const direct = await newWebsite();
      const team = await newWebsite();
      const unassigned = await newWebsite();
      const amsOnly = await newWebsite({ contexts: [AMS] });
      await createUserWebsite(h.dataSource, { websiteId: direct, userId: monitor.id });
      await createUserWebsite(h.dataSource, { websiteId: amsOnly, userId: monitor.id });
      await createUserWebsite(h.dataSource, { websiteId: unassigned, userId: teamMonitor.id });
      await createTeamWebsite(h.dataSource, { teamId, websiteId: team });

      expect(await ids({}, monitor)).toEqual([direct]);
      expect(await ids({}, teamMonitor)).toEqual([team, unassigned]);
      expect(await ids({}, outsider)).toEqual([]);
    });

    it('lets an admin pick another context', async () => {
      await newWebsite({ contexts: [AMS] });
      const monitored = await newWebsite({ contexts: [MONITOR] });

      expect(await ids({}, admin, [ContextEnum.MONITOR])).toEqual([monitored]);
    });

    // BUG: the context join returns one row per matching context
    it.failing('does not repeat a website that has several of the requested contexts', async () => {
      const website = await newWebsite({ contexts: [AMS, MONITOR] });

      expect(await ids({}, admin, [ContextEnum.AMS, ContextEnum.MONITOR])).toEqual([website]);
    });
  });

  describe('score, sorting and pagination', () => {
    it('returns the average of the latest score of each active page', async () => {
      const website = await newWebsite({ contexts: [AMS] });
      const evaluated = await newPage(website);
      for (const [score, year] of [
        ['1.0', '2025'],
        ['8.0', '2026'],
      ]) {
        await createEvaluation(h.dataSource, {
          pageId: evaluated,
          score,
          createdAt: new Date(`${year}-01-01`),
        });
      }
      await newPage(website, '5.0');
      await newPage(website, '0.0', { archivedAt: new Date() });
      await newPage(website, '0.0', { deletedAt: new Date() });
      await newPage(website);
      await newWebsite({ contexts: [AMS] });

      expect((await list()).data.map((w) => w.avgScore)).toEqual([6.5, null]);
    });

    it('sorts by score, leaving websites without score last', async () => {
      const none = await newWebsite({ contexts: [AMS] });
      const low = await newWebsite({ contexts: [AMS] });
      const high = await newWebsite({ contexts: [AMS] });
      await newPage(low, '2.0');
      await newPage(high, '9.0');

      expect(await ids({ sorts: { score: 'DESC' } })).toEqual([high, low, none]);
      expect(await ids({ sorts: { score: 'ASC' } })).toEqual([low, high, none]);
    });

    it('sorts by title', async () => {
      const b = await newWebsite({ contexts: [AMS], title: 'Bravo' });
      const a = await newWebsite({ contexts: [AMS], title: 'Alpha' });

      expect(await ids({ sorts: { title: 'ASC' } })).toEqual([a, b]);
    });

    it('paginates', async () => {
      const created: number[] = [];
      for (let i = 0; i < 3; i++) created.push(await newWebsite({ contexts: [AMS] }));

      const body = await list({ pagination: { limit: 2, page: 2 } });

      expect(body.data.map((w) => w.id)).toEqual([created[2]]);
      expect(body.meta).toMatchObject({ totalItems: 3, totalPages: 2, currentPage: 2 });
    });
  });

  describe('filters', () => {
    it('searches by title and by base url', async () => {
      const byTitle = await newWebsite({ contexts: [AMS], title: 'University of Lisbon' });
      const byUrl = await newWebsite({ contexts: [AMS], baseUrl: 'https://ciencias.test' });

      expect(await ids({ filters: { searchTerm: 'lisbon' } })).toEqual([byTitle]);
      expect(await ids({ filters: { searchTerm: 'CIENCIAS' } })).toEqual([byUrl]);
    });

    it('filters by base url, ids and institution', async () => {
      const institutionId = await newInstitution();
      const first = await newWebsite({ contexts: [AMS], baseUrl: 'https://one.test' });
      const second = await newWebsite({ contexts: [AMS], institutionId });
      await newWebsite({ contexts: [AMS] });

      expect(await ids({ filters: { baseUrl: 'https://one.test' } })).toEqual([first]);
      expect(await ids({ filters: { ids: [first, second] } })).toEqual([first, second]);
      expect(await ids({ filters: { institutionId } })).toEqual([second]);
    });

    it('filters by tag', async () => {
      const tag = await newTag();
      const tagged = await newWebsite({ contexts: [AMS] });
      await newWebsite({ contexts: [AMS] });
      await createTagWebsite(h.dataSource, { tagId: tag, websiteId: tagged });

      const body = await list({ filters: { tagId: tag } });

      expect(body.data.map((w) => w.id)).toEqual([tagged]);
      expect(body.meta.totalItems).toBe(1);
    });

    it.each([
      ['UNION', 2],
      ['INTERSECTION', 1],
    ])('filters by a %s directory', async (strategy, expected) => {
      const directory = await createDirectory(h.dataSource, {
        tagMatchingStrategy: strategy as TagMatchingStrategyType,
      });
      const directoryTags = [await newTag(), await newTag()];
      const both = await newWebsite({ contexts: [AMS] });
      const one = await newWebsite({ contexts: [AMS] });
      await newWebsite({ contexts: [AMS] });
      await createDirectoryTags(h.dataSource, directory.id, directoryTags);
      for (const tagId of directoryTags) {
        await createTagWebsite(h.dataSource, { tagId, websiteId: both });
      }
      await createTagWebsite(h.dataSource, { tagId: directoryTags[0], websiteId: one });

      expect(await ids({ filters: { directoryId: directory.id } })).toEqual(
        [both, one].slice(0, expected),
      );
    });

    // BUG: the DTO accepts filters[title] but the repository has no filter for it
    it.failing('filters by title', async () => {
      const wanted = await newWebsite({ contexts: [AMS], title: 'Wanted' });
      await newWebsite({ contexts: [AMS], title: 'Other' });

      expect(await ids({ filters: { title: 'Wanted' } })).toEqual([wanted]);
    });
  });

  describe('findOne', () => {
    it('returns the website with its institution', async () => {
      const institutionId = await newInstitution();
      const website = await newWebsite({ institutionId });

      expect(await h.service.findOne(website, { user: admin })).toMatchObject({
        id: website,
        institution: { id: institutionId },
      });
    });

    it('throws NotFound for a website that does not exist', async () => {
      await expect(h.service.findOne(999999, { user: admin })).rejects.toThrow(NotFoundException);
    });
  });
});
