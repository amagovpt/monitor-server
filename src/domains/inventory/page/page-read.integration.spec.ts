import { NotFoundException } from '@nestjs/common';

import { AuthenticatedUser, RoleSlug } from 'src/core/authentication/interfaces/types';
import {
  AMS,
  createEvaluation,
  createEvaluationContext,
  createWebsite,
  MONITOR,
} from 'test/factories';
import { setupPageHarness } from 'test/harnesses/page.test-harness';
import { ContextEnum } from '../context/context.enum';

const PAGE_FIELDS = [
  'archivedAt',
  'createdAt',
  'createdById',
  'deletedAt',
  'deletedById',
  'evaluation',
  'id',
  'isInObservatory',
  'updatedAt',
  'updatedById',
  'url',
  'websiteId',
];

describe('Pages: reading (Postgres)', () => {
  const h = setupPageHarness();
  const { newPage } = h;

  let monitor: AuthenticatedUser;
  let admin: AuthenticatedUser;
  let own: number;
  let other: number;

  beforeAll(async () => {
    monitor = await h.actor(RoleSlug.MONITOR, MONITOR);
    admin = await h.actor(RoleSlug.ADMIN, AMS);
  });

  beforeEach(async () => {
    own = (await createWebsite(h.dataSource)).id;
    other = (await createWebsite(h.dataSource, { title: 'Faculty of Sciences' })).id;
  });

  const list = (query: object = {}, user = monitor, contexts: ContextEnum[] = []) =>
    h.service.findAll(query, contexts, { user });
  const ids = async (...args: Parameters<typeof list>) =>
    (await list(...args)).data.map((p) => p.id);
  /** An evaluation of the contexts given, of the Monitor when none is. */
  const evaluate = async (
    overrides: Parameters<typeof createEvaluation>[1],
    contexts = [MONITOR],
  ) => {
    const evaluation = await createEvaluation(h.dataSource, overrides);
    for (const contextId of contexts) {
      await createEvaluationContext(h.dataSource, { evaluationId: evaluation.id, contextId });
    }
    return evaluation;
  };

  describe('evaluations and contexts', () => {
    let page: number;
    let other: number;

    beforeEach(async () => {
      page = await newPage(own, { contexts: [AMS, MONITOR] });
      other = await newPage(own, { contexts: [AMS, MONITOR] });
      const older = new Date('2026-01-01');
      const newer = new Date('2026-06-01');
      await evaluate({ pageId: page, score: '3.0', createdAt: older }, [MONITOR]);
      await evaluate({ pageId: page, score: '9.0', createdAt: newer }, [AMS]);
      await evaluate({ pageId: other, score: '5.0', createdAt: older }, [MONITOR]);
      await evaluate({ pageId: other, score: '4.0', createdAt: newer }, [AMS]);
    });

    const scores = async (user: AuthenticatedUser, contexts: ContextEnum[] = []) =>
      (await list({}, user, contexts)).data.map((p) => p.evaluation?.score);

    it('gives Monitor only the evaluations of Monitor, even when the AMS ones are newer', async () => {
      expect(await scores(monitor)).toEqual([3, 5]);
      expect((await h.service.findPageById(own, page, { user: monitor })).score).toBe(3);
      expect(await ids({ sortings: { score: 'DESC' } })).toEqual([other, page]);
    });

    it('gives the AMS the evaluations of the contexts it asks for', async () => {
      expect(await scores(admin)).toEqual([9, 4]);
      expect(await scores(admin, [ContextEnum.MONITOR])).toEqual([3, 5]);
      expect((await h.service.findPageById(own, page, { user: admin })).score).toBe(9);
    });

    it('gives no evaluation to a page evaluated only in another context', async () => {
      const onlyAms = await newPage(own, { contexts: [AMS, MONITOR] });
      await evaluate({ pageId: onlyAms, score: '7.0' }, [AMS]);

      const found = (await list()).data.find((p) => p.id === onlyAms);

      expect(found?.evaluation).toBeNull();
      expect((await h.service.findPageById(own, onlyAms, { user: monitor })).score).toBeNull();
    });
  });

  describe('findAll', () => {
    it('lists only the pages of the context of the user, ordered by id', async () => {
      const first = await newPage(own);
      await newPage(own, { contexts: [AMS] });
      const second = await newPage(own, { contexts: [MONITOR, AMS] });

      const body = await list();

      expect(body.data.map((p) => p.id)).toEqual([first, second]);
      expect(body.meta).toMatchObject({ totalItems: 2, totalPages: 1, currentPage: 1 });
    });

    it('lets an admin pick another context', async () => {
      await newPage(own, { contexts: [AMS] });
      const monitored = await newPage(own);

      expect(await ids({}, admin, [ContextEnum.MONITOR])).toEqual([monitored]);
    });

    it('does not repeat a page that belongs to several of the requested contexts', async () => {
      const page = await newPage(own, { contexts: [AMS, MONITOR] });

      const body = await list({}, admin, [ContextEnum.AMS, ContextEnum.MONITOR]);

      expect(body.data.map((p) => p.id)).toEqual([page]);
      expect(body.meta.totalItems).toBe(1);
    });

    it('returns the latest evaluation of each page, or null', async () => {
      const evaluated = await newPage(own);
      const never = await newPage(own);
      for (const [score, year] of [
        ['3.0', '2025'],
        ['8.0', '2026'],
      ]) {
        const createdAt = new Date(`${year}-01-01`);
        await evaluate({ pageId: evaluated, score, createdAt });
      }

      const { data } = await list();

      expect(data[0]).toMatchObject({ id: evaluated, evaluation: { score: 8 } });
      expect(data[1]).toMatchObject({ id: never, evaluation: null });
    });

    it('gives the same fields to every context, isInObservatory included', async () => {
      await newPage(own, { contexts: [AMS, MONITOR], isInObservatory: true });

      for (const user of [admin, monitor]) {
        const [page] = (await list({}, user)).data;

        expect(Object.keys(page).sort()).toEqual(PAGE_FIELDS);
        expect(page).toMatchObject({ isInObservatory: true, evaluation: null });
        expect(page).not.toHaveProperty('urlHash');
      }
    });

    it('gives every field of the latest evaluation, with the score as a number', async () => {
      const page = await newPage(own);
      const evaluation = await evaluate({
        pageId: page,
        score: '6.8',
        A: 4,
        AA: 5,
        AAA: 0,
        tagCount: 562,
      } as never);

      const [listed] = (await list()).data;

      expect(listed.evaluation).toEqual({
        id: evaluation.id,
        score: 6.8,
        createdAt: expect.any(Date),
        A: 4,
        AA: 5,
        AAA: 0,
        tagCount: 562,
      });
    });

    it('paginates', async () => {
      const created: number[] = [];
      for (let i = 0; i < 3; i++) created.push(await newPage(own));

      const body = await list({ pagination: { limit: 2, page: 2 } });

      expect(body.data.map((p) => p.id)).toEqual([created[2]]);
      expect(body.meta).toMatchObject({ totalItems: 3, totalPages: 2, currentPage: 2 });
    });

    it('filters by website', async () => {
      await newPage(own);
      const wanted = await newPage(other);

      const body = await list({ filters: { websiteId: other } });

      expect(body.data.map((p) => p.id)).toEqual([wanted]);
      expect(body.meta.totalItems).toBe(1);
    });

    it('searches by page url and by website title', async () => {
      const byUrl = await newPage(own, { url: 'https://x.test/contacts' });
      const byTitle = await newPage(other);

      expect(await ids({ filters: { searchTerm: 'CONTACT' } })).toEqual([byUrl]);
      expect(await ids({ filters: { searchTerm: 'sciences' } })).toEqual([byTitle]);
    });

    it('filters archived and non archived pages', async () => {
      const active = await newPage(own);
      const archived = await newPage(own, { archivedAt: new Date() });

      expect(await ids({ filters: { archived: true } })).toEqual([archived]);
      expect(await ids({ filters: { archived: false } })).toEqual([active]);
    });

    it('sorts by score, leaving never evaluated pages last', async () => {
      const never = await newPage(own);
      const low = await newPage(own);
      const high = await newPage(own);
      await evaluate({ pageId: low, score: '2.0' });
      await evaluate({ pageId: high, score: '9.0' });

      expect(await ids({ sortings: { score: 'DESC' } })).toEqual([high, low, never]);
      expect(await ids({ sortings: { score: 'ASC' } })).toEqual([low, high, never]);
    });

    it('sorts by url', async () => {
      const b = await newPage(own, { url: 'https://x.test/b' });
      const a = await newPage(own, { url: 'https://x.test/a' });

      expect(await ids({ sortings: { url: 'ASC' } })).toEqual([a, b]);
    });
  });

  describe('findPageById', () => {
    const find = (pageId: number) => h.service.findPageById(own, pageId, { user: monitor });

    it('returns the page, with no score when it was never evaluated', async () => {
      const page = await newPage(own);

      const found = await find(page);

      expect(found).toMatchObject({ id: page, websiteId: own, score: null });
      expect(Object.keys(found).sort()).toEqual([
        'archivedAt',
        'createdAt',
        'createdById',
        'deletedAt',
        'deletedById',
        'id',
        'isInObservatory',
        'score',
        'updatedAt',
        'updatedById',
        'url',
        'websiteId',
      ]);
      expect(found).not.toHaveProperty('urlHash');
    });

    it('gives the score of the most recent evaluation as a number', async () => {
      const page = await newPage(own);
      await evaluate({
        pageId: page,
        score: '4.0',
        createdAt: new Date('2026-01-01'),
      });
      await evaluate({
        pageId: page,
        score: '8.5',
        createdAt: new Date('2026-06-01'),
      });

      expect((await find(page)).score).toBe(8.5);
    });

    it.each([
      ['belongs to another website', () => other, {}],
      ['is outside the context of the user', () => own, { contexts: [AMS] }],
      ['is soft deleted', () => own, { deletedAt: new Date() }],
    ])('throws NotFound when the page %s', async (_label, websiteId, options) => {
      const page = await newPage(websiteId(), options);

      await expect(find(page)).rejects.toThrow(NotFoundException);
    });
  });
});
