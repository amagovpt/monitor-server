import { ConflictException, NotFoundException } from '@nestjs/common';

import { AuthenticatedUser, RoleSlug } from 'src/core/authentication/interfaces/types';
import { AUTHORIZATION_ACTION } from 'src/core/authorization/registry/registry.keys';
import { Evaluation } from 'src/domains/audit-engine/evaluation/entities/evaluation.entity';
import { ContextEnum } from '../context/context.enum';
import { Page } from '../page/page.entity';
import { CreateWebsiteDto } from './dto/create-website.dto';
import { UpdateWebsiteDto } from './dto/update-website.dto';
import { WebsiteDTO } from './dto/response/website.dto';
import { WebsiteQueryRequestDTO } from './dto/request/query/website-query-request.dto';
import { Website } from './website.entity';
import {
  AMS,
  buildAuthenticatedUser,
  createEvaluation,
  createInstitution,
  createPage,
  createPageContext,
  createSoftDeletedWebsite,
  createUser,
  createWebsite,
  MONITOR,
  OBSERVATORY,
  WebsiteData,
} from 'test/factories';
import { setupWebsiteHarness } from 'test/harnesses/website.test-harness';

describe('Websites: writing (Postgres)', () => {
  const h = setupWebsiteHarness();
  const { websiteRow, pageRow, contextsOf, outbox } = h;

  const newWebsite = async (data?: WebsiteData) => (await createWebsite(h.dataSource, data)).id;
  /** With a score, the page also gets an evaluation. */
  const newPage = async (websiteId: number, score?: string, data: Partial<Page> = {}) => {
    const { id } = await createPage(h.dataSource, { websiteId, ...data });
    if (score) await createEvaluation(h.dataSource, { pageId: id, score });
    return id;
  };
  const newInstitution = async () => (await createInstitution(h.dataSource)).id;

  let admin: AuthenticatedUser;

  beforeAll(async () => {
    admin = buildAuthenticatedUser(await createUser(h.dataSource), RoleSlug.ADMIN, AMS);
  });

  const create = (dto: { title: string; baseUrl: string }) =>
    h.service.createWebsite(dto as CreateWebsiteDto, { user: admin });
  const update = (id: number, dto: Partial<UpdateWebsiteDto>) =>
    h.service.update(id, dto as UpdateWebsiteDto, { user: admin });
  const changeUrl = (id: number, url: string) =>
    h.service.changeWebsiteUrl(id, url, { user: admin });
  const changeContexts = (id: number, contexts: ContextEnum[]) =>
    h.service.changeWebsiteContexts(id, contexts);
  const remove = (ids: number[]) => h.service.delete(ids, { user: admin });
  const listedIds = async () =>
    (await h.service.findMany({} as WebsiteQueryRequestDTO, [], { user: admin })).data.map(
      (w) => w.id,
    );

  describe('create', () => {
    const valid = { title: 'New site', baseUrl: 'https://new.test' };

    it('creates a normalized website in the AMS context and queues the FGA event', async () => {
      const { id } = await create({ title: 'New site', baseUrl: 'https://New.Test/' });

      expect(await websiteRow(id)).toMatchObject({
        title: 'New site',
        base_url: 'https://new.test',
        created_by_id: admin.id,
      });
      expect(await contextsOf(id)).toEqual([AMS]);
      expect(await outbox()).toMatchObject([
        { payload: { action: AUTHORIZATION_ACTION.WEBSITE_CREATE, resourceId: id } },
      ]);
    });

    it.each(['https://new.test', 'https://NEW.test/'])(
      'throws Conflict when %s is already taken',
      async (baseUrl) => {
        await newWebsite({ baseUrl: valid.baseUrl });

        await expect(create({ ...valid, baseUrl })).rejects.toThrow(ConflictException);
      },
    );

    it('creates only one website when the same new baseUrl is created at the same time', async () => {
      const results = await Promise.allSettled([
        create({ title: 'First', baseUrl: valid.baseUrl }),
        create({ title: 'Second', baseUrl: valid.baseUrl }),
      ]);

      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
      expect(await h.dataSource.getRepository(Website).countBy({ baseUrl: valid.baseUrl })).toBe(1);
    });

    it('restores a deleted website that has the same baseUrl', async () => {
      const institutionId = await newInstitution();
      const website = await newWebsite({ baseUrl: valid.baseUrl, institutionId });
      await newPage(website, '5.0');
      await remove([website]);
      await h.dataSource.query('TRUNCATE outbox');

      const restored = await create(valid);

      expect(restored.id).toBe(website);
      expect(await websiteRow(website)).toMatchObject({
        title: valid.title,
        institution_id: institutionId,
        deleted_at: null,
        deleted_by_id: null,
        updated_by_id: admin.id,
      });
      expect(await contextsOf(website)).toEqual([AMS, MONITOR]);
      expect(await h.dataSource.getRepository(Website).count()).toBe(1);
      expect(await outbox()).toMatchObject([
        { payload: { action: AUTHORIZATION_ACTION.WEBSITE_CREATE, resourceId: website } },
      ]);
      expect(await listedIds()).toEqual([website]);
    });

    it('does not keep the website when the outbox event cannot be written', async () => {
      const spy = jest
        .spyOn(h.outboxService, 'putInOutbox')
        .mockRejectedValueOnce(new Error('down'));

      await expect(create(valid)).rejects.toThrow('down');
      spy.mockRestore();

      expect(await h.dataSource.getRepository(Website).count()).toBe(0);
    });
  });

  describe('update', () => {
    it('changes only the given fields', async () => {
      const institutionId = await newInstitution();
      const website = await newWebsite({ baseUrl: 'https://keep.test' });

      await update(website, { title: 'Renamed', institutionId });

      expect(await websiteRow(website)).toMatchObject({
        title: 'Renamed',
        institution_id: institutionId,
        base_url: 'https://keep.test',
        updated_by_id: admin.id,
      });
    });
  });

  describe('changeWebsiteUrl', () => {
    it('changes the url and archives the pages outside it', async () => {
      const website = await newWebsite({ baseUrl: 'https://old.test' });
      const other = await newWebsite();
      const outside = await newPage(website, undefined, { url: 'https://old.test/a' });
      const root = await newPage(website, undefined, { url: 'https://new.test' });
      const inside = await newPage(website, undefined, {
        url: 'https://new.test/a',
        archivedAt: new Date(),
      });
      const lookalike = await newPage(website, undefined, { url: 'https://new.testing/a' });
      const foreign = await newPage(other, undefined, { url: 'https://old.test/b' });

      await changeUrl(website, 'https://New.Test/');

      expect(await websiteRow(website)).toMatchObject({
        base_url: 'https://new.test',
        updated_by_id: admin.id,
      });
      expect((await pageRow(outside))?.archived_at).toBeInstanceOf(Date);
      expect((await pageRow(lookalike))?.archived_at).toBeInstanceOf(Date);
      expect((await pageRow(root))?.archived_at).toBeNull();
      expect((await pageRow(inside))?.archived_at).toBeNull();
      expect((await pageRow(foreign))?.archived_at).toBeNull();
    });

    it('keeps the pages untouched when the url belongs to another website', async () => {
      await newWebsite({ baseUrl: 'https://taken.test' });
      const website = await newWebsite({ baseUrl: 'https://old.test' });
      const page = await newPage(website, undefined, { url: 'https://old.test/a' });

      await expect(changeUrl(website, 'https://Taken.test/')).rejects.toThrow(ConflictException);

      expect((await pageRow(page))?.archived_at).toBeNull();
    });
  });

  describe('changeWebsiteContexts', () => {
    it('replaces the contexts of that website only', async () => {
      const website = await newWebsite({ contexts: [AMS] });
      const other = await newWebsite({ contexts: [AMS] });

      await changeContexts(website, [ContextEnum.MONITOR, ContextEnum.OBSERVATORY]);

      expect(await contextsOf(website)).toEqual([MONITOR, OBSERVATORY]);
      expect(await contextsOf(other)).toEqual([AMS]);
    });
  });

  describe('what the writes give back', () => {
    const WRITE_FIELDS = [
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

    it.each([
      ['create', () => create({ title: 'Given', baseUrl: 'https://given.test' })],
      ['update', async () => update(await newWebsite({ contexts: [AMS] }), { title: 'Renamed' })],
      [
        'changeWebsiteUrl',
        async () => changeUrl(await newWebsite({ contexts: [AMS] }), 'https://moved.test'),
      ],
      [
        'changeWebsiteContexts',
        async () =>
          changeContexts(await newWebsite({ contexts: [AMS] }), [
            ContextEnum.AMS,
            ContextEnum.MONITOR,
          ]),
      ],
    ])('%s gives the website with its fields and no others', async (_name, write) => {
      const website = await write();

      expect(website).toBeInstanceOf(WebsiteDTO);
      expect(Object.keys(website).sort()).toEqual(WRITE_FIELDS);
      expect(website).toMatchObject({ deletedAt: null, deletedById: null });
    });

    it('gives the values that were written', async () => {
      const institutionId = await newInstitution();
      const id = await newWebsite({ contexts: [AMS] });

      expect(await update(id, { title: 'Renamed', institutionId })).toMatchObject({
        id,
        title: 'Renamed',
        institutionId,
        updatedById: admin.id,
      });
      expect(await changeUrl(id, 'https://Moved.test/')).toMatchObject({
        id,
        baseUrl: 'https://moved.test',
      });
    });
  });

  describe('delete', () => {
    it('hard deletes websites without evaluations, with their pages', async () => {
      const website = await newWebsite();
      const kept = await newWebsite();
      const page = await newPage(website);
      await createPageContext(h.dataSource, { pageId: page, contextId: MONITOR });

      await remove([website]);

      expect(await websiteRow(website)).toBeUndefined();
      expect(await pageRow(page)).toBeUndefined();
      expect(await websiteRow(kept)).toBeDefined();
    });

    it('soft deletes websites with evaluations, with their pages', async () => {
      const website = await newWebsite({ contexts: [AMS] });
      const page = await newPage(website, '5.0');

      await remove([website]);

      const deleted = { deleted_at: expect.any(Date), deleted_by_id: admin.id };
      expect(await websiteRow(website)).toMatchObject(deleted);
      expect(await pageRow(page)).toMatchObject(deleted);
      expect(await h.dataSource.getRepository(Evaluation).countBy({ pageId: page })).toBe(1);
      expect(await listedIds()).toEqual([]);
    });

    it('queues one FGA event with the affected websites', async () => {
      const hard = await newWebsite();
      const soft = await newWebsite();
      await newPage(soft, '5.0');

      await remove([hard, soft, 999999]);

      expect(await outbox()).toMatchObject([
        {
          payload: {
            action: AUTHORIZATION_ACTION.WEBSITE_DELETE,
            hardDeletedIds: [hard],
            softDeletedIds: [soft],
          },
        },
      ]);
    });

    it('queues nothing when no website is affected', async () => {
      await remove([999999]);

      expect(await outbox()).toEqual([]);
    });

    it('ignores a website that is already soft deleted', async () => {
      const website = await newWebsite();
      await newPage(website, '5.0');
      await remove([website]);
      const first = await websiteRow(website);

      await remove([website]);

      expect((await websiteRow(website))?.deleted_at).toEqual(first?.deleted_at);
      expect(await outbox()).toHaveLength(1);
    });
  });

  describe.each([
    ['findOne', (id: number) => h.service.findOne(id, { user: admin })],
    ['update', (id: number) => update(id, { title: 'x' })],
    ['changeWebsiteUrl', (id: number) => changeUrl(id, 'https://x.test')],
    ['changeWebsiteContexts', (id: number) => changeContexts(id, [ContextEnum.AMS])],
  ])('%s', (_name, act) => {
    it('throws NotFound for a website that does not exist', async () => {
      await expect(act(999999)).rejects.toThrow(NotFoundException);
    });

    it('throws NotFound for a soft deleted website and leaves it untouched', async () => {
      const { id: website } = await createSoftDeletedWebsite({
        createWebsite: () => createWebsite(h.dataSource),
        createEvaluatedPage: (websiteId) => newPage(websiteId, '5.0'),
        deleteWebsites: remove,
      });
      const before = await websiteRow(website);

      await expect(act(website)).rejects.toThrow(NotFoundException);

      expect(await websiteRow(website)).toEqual(before);
      expect(await contextsOf(website)).toEqual([MONITOR]);
    });
  });
});
