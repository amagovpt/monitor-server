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
  createEvaluationContext,
  createInstitution,
  createPage,
  createPageContext,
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
  /** The list and the detail give a website with these fields, and no others */
  const READ_FIELDS = [
    'avgScore',
    'baseUrl',
    'createdAt',
    'createdById',
    'deletedAt',
    'deletedById',
    'id',
    'institutionId',
    'isInObservatory',
    'title',
    'updatedAt',
    'updatedById',
  ];

  const actor = async (role: RoleSlug, contextId: number) =>
    buildAuthenticatedUser(await createUser(h.dataSource), role, contextId);
  const newWebsite = async (data?: WebsiteData) => (await createWebsite(h.dataSource, data)).id;
  /** An evaluation of the context, as a page of that context gets them. */
  const evaluate = async (pageId: number, score: string, contextId = AMS, createdAt?: Date) => {
    const { id } = await createEvaluation(h.dataSource, {
      pageId,
      score,
      ...(createdAt && { createdAt }),
    });
    await createEvaluationContext(h.dataSource, { evaluationId: id, contextId });
  };
  /** The page belongs to the context; with a score, it also gets an evaluation of it. */
  const newPage = async (
    websiteId: number,
    score?: string,
    data: Partial<Page> = {},
    contextId = AMS,
  ) => {
    const { id } = await createPage(h.dataSource, { websiteId, ...data });
    await createPageContext(h.dataSource, { pageId: id, contextId });
    if (score) await evaluate(id, score, contextId);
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
    it('gives each website with only the fields of the list', async () => {
      const institution = await newInstitution();
      await newWebsite({ contexts: [AMS], institutionId: institution });
      const admin = await actor(RoleSlug.ADMIN, AMS);

      const { data } = await h.service.findMany({} as WebsiteQueryRequestDTO, [], { user: admin });

      expect(data).toHaveLength(1);
      expect(Object.keys(data[0]).sort()).toEqual(READ_FIELDS);
      expect(data[0]).toMatchObject({
        institutionId: institution,
        isInObservatory: expect.any(Boolean),
        deletedAt: null,
        deletedById: null,
        avgScore: null,
      });
    });

    it('returns the average of the latest score of each active page', async () => {
      const website = await newWebsite({ contexts: [AMS] });
      const evaluated = await newPage(website);
      for (const [score, year] of [
        ['1.0', '2025'],
        ['8.0', '2026'],
      ]) {
        await evaluate(evaluated, score, AMS, new Date(`${year}-01-01`));
      }
      await newPage(website, '5.0');
      await newPage(website, '0.0', { archivedAt: new Date() });
      await newPage(website, '0.0', { deletedAt: new Date() });
      await newPage(website);
      await newWebsite({ contexts: [AMS] });

      expect((await list()).data.map((w) => w.avgScore)).toEqual([6.5, null]);
    });

    it('counts only the evaluations of the context of who asks', async () => {
      const website = await newWebsite({ contexts: [AMS, MONITOR] });
      await createUserWebsite(h.dataSource, { websiteId: website, userId: monitor.id });
      const page = await newPage(website, '2.0');
      await createPageContext(h.dataSource, { pageId: page, contextId: MONITOR });
      await evaluate(page, '8.0', MONITOR, new Date(Date.now() + 60_000)); // the latest of all

      expect((await list({}, admin)).data[0].avgScore).toBe(2);
      expect((await list({}, monitor)).data[0].avgScore).toBe(8);
    });

    it('counts only the pages of the context of who asks', async () => {
      const website = await newWebsite({ contexts: [AMS] });
      await newPage(website, '4.0');
      const outside = (await createPage(h.dataSource, { websiteId: website })).id;
      await evaluate(outside, '10.0'); // an AMS evaluation, on a page that is not an AMS page

      expect((await list()).data[0].avgScore).toBe(4);
    });

    it('gives the same score whether or not the list is sorted by score', async () => {
      const [a, b, c] = [
        await newWebsite({ contexts: [AMS] }),
        await newWebsite({ contexts: [AMS] }),
        await newWebsite({ contexts: [AMS] }),
      ];
      await newPage(a, '3.0');
      await newPage(a, '6.0');
      await newPage(b, '9.0');
      await newPage(c, '5.0', {}, MONITOR); // an evaluation of the Monitor does not count for AMS
      const scores = async (query: object) =>
        Object.fromEntries((await list(query)).data.map((w) => [w.id, w.avgScore]));

      expect(await scores({})).toEqual({ [a]: 4.5, [b]: 9, [c]: null });
      expect(await scores({ sorts: { score: 'DESC' } })).toEqual(await scores({}));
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
    it('gives the fields of the list, with the institution instead of its id', async () => {
      const institutionId = await newInstitution();
      const website = await newWebsite({ contexts: [AMS], institutionId });
      await newPage(website, '8.0');
      const admin = await actor(RoleSlug.ADMIN, AMS);

      const detail = await h.service.findOne(website, { user: admin });
      const { data } = await h.service.findMany(
        { filters: { institutionId } } as WebsiteQueryRequestDTO,
        [],
        { user: admin },
      );

      const { institution, ...fields } = detail;
      expect(Object.keys(fields).sort()).toEqual(
        READ_FIELDS.filter((field) => field !== 'institutionId'),
      );
      expect(detail).toMatchObject({ id: website, avgScore: 8 });
      expect(detail).not.toHaveProperty('institutionId');
      expect(institution?.id).toBe(institutionId);
      // the same as the list, with the institution instead of its id
      const { institutionId: listed, ...listedFields } = data[0];
      expect(listed).toBe(institutionId);
      expect(fields).toEqual(listedFields);
    });

    it('gives the institution with its own fields, or null when the website has none', async () => {
      const institutionId = await newInstitution();
      const withInstitution = await newWebsite({ contexts: [AMS], institutionId });
      const without = await newWebsite({ contexts: [AMS] });
      const admin = await actor(RoleSlug.ADMIN, AMS);

      const detail = await h.service.findOne(withInstitution, { user: admin });
      expect(Object.keys(detail.institution!).sort()).toEqual([
        'createdAt',
        'createdById',
        'id',
        'longName',
        'shortName',
        'updatedAt',
        'updatedById',
      ]);
      expect(detail.institution).toMatchObject({ id: institutionId });
      expect((await h.service.findOne(without, { user: admin })).institution).toBeNull();
    });

    it('gives a null score for a website without evaluations', async () => {
      const website = await newWebsite({ contexts: [AMS] });
      await newPage(website);
      const admin = await actor(RoleSlug.ADMIN, AMS);

      expect((await h.service.findOne(website, { user: admin })).avgScore).toBeNull();
    });

    it('gives the score of the context of who asks', async () => {
      const website = await newWebsite({ contexts: [AMS, MONITOR] });
      await newPage(website, '8.0', {}, AMS);
      await newPage(website, '4.0', {}, MONITOR);
      const admin = await actor(RoleSlug.ADMIN, AMS);
      const monitor = await actor(RoleSlug.MONITOR, MONITOR);

      expect((await h.service.findOne(website, { user: admin })).avgScore).toBe(8);
      expect((await h.service.findOne(website, { user: monitor })).avgScore).toBe(4);
    });

    it('throws NotFound for a website that does not exist', async () => {
      const admin = await actor(RoleSlug.ADMIN, AMS);

      await expect(h.service.findOne(999999, { user: admin })).rejects.toThrow(NotFoundException);
    });

    it('throws NotFound for a deleted website', async () => {
      const website = await newWebsite({ contexts: [AMS], deletedAt: new Date() });
      const admin = await actor(RoleSlug.ADMIN, AMS);

      await expect(h.service.findOne(website, { user: admin })).rejects.toThrow(NotFoundException);
    });
  });
});
