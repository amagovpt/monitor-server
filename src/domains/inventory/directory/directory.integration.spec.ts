import { NotFoundException } from '@nestjs/common';

import { AuthenticatedUser } from 'src/core/authentication/interfaces/types';
import {
  AMS,
  MONITOR,
  createDirectory,
  createDirectoryTags,
  createEvaluation,
  createEvaluationContext,
  createPage,
  createPageContext,
  createTag,
  createTagWebsite,
  createWebsite,
} from 'test/factories';
import { setupDirectoryHarness } from 'test/harnesses/directory.test-harness';
import { Tag } from '../tag/tag.entity';
import { Directory, TagMatchingStrategyType } from './directory.entity';
import { UpdateDirectory } from './dto/update-diretory.dto';

describe('Directories (Postgres)', () => {
  const h = setupDirectoryHarness();
  let author: AuthenticatedUser;
  let editor: AuthenticatedUser;

  beforeAll(async () => {
    author = await h.admin();
    editor = await h.admin();
  });

  const newDirectory = async (data: Partial<Directory> = {}) =>
    (await createDirectory(h.dataSource, data)).id;
  const find = (id: number) => h.dataSource.getRepository(Directory).findOneBy({ id });
  const count = () => h.dataSource.getRepository(Directory).count();
  const update = (id: number, dto: Partial<UpdateDirectory>) =>
    h.service.update(id, dto as UpdateDirectory, { user: editor });
  const remove = (id: number) => h.service.delete([id], { user: author });

  const list = (query: object = {}) => h.service.findAll(query as never, { user: author });
  const ids = async (query: object = {}) => (await list(query)).data.map((d) => d.id);

  describe('findAll', () => {
    it('filters by part of the name', async () => {
      const wanted = await newDirectory({ name: 'Public Administration' });
      await newDirectory({ name: 'Universities' });

      expect(await ids({ filters: { name: 'Admin' } })).toEqual([wanted]);
      expect(await ids({ filters: { searchTerm: 'Public' } })).toEqual([wanted]);
    });

    it('ignores the case when searching by name', async () => {
      const wanted = await newDirectory({ name: 'Public Administration' });
      await newDirectory({ name: 'Universities' });

      expect(await ids({ filters: { name: 'administration' } })).toEqual([wanted]);
      expect(await ids({ filters: { searchTerm: 'PUBLIC' } })).toEqual([wanted]);
    });

    it('filters by id, ids and observatory', async () => {
      const first = await newDirectory({ isInObservatory: true });
      const second = await newDirectory();
      await newDirectory();

      expect(await ids({ filters: { id: second } })).toEqual([second]);
      expect(await ids({ filters: { ids: [first, second] } })).toHaveLength(2);
      expect(await ids({ filters: { isInObservatory: true } })).toEqual([first]);
    });

    it('sorts by id and by name', async () => {
      const bravo = await newDirectory({ name: 'Bravo' });
      const alpha = await newDirectory({ name: 'Alpha' });

      expect(await ids({ sorts: { id: 'DESC' } })).toEqual([alpha, bravo]);
      expect(await ids({ sorts: { name: 'ASC' } })).toEqual([alpha, bravo]);
      expect(await ids({ sorts: { name: 'DESC' } })).toEqual([bravo, alpha]);
    });

    it('returns only the fields of the DTO', async () => {
      await h.service.createOne(
        { name: 'Public', strategy: 'UNION', isInObservatory: false },
        { user: author },
      );

      // As serialized in the response: unselected properties are undefined and disappear
      const [row] = JSON.parse(JSON.stringify((await list()).data)) as object[];

      expect(Object.keys(row).sort()).toEqual([
        'avgScore',
        'createdAt',
        'id',
        'isInObservatory',
        'name',
        'tagMatchingStrategy',
        'updatedAt',
      ]);
    });

    describe('score', () => {
      const newWebsite = async () => (await createWebsite(h.dataSource)).id;
      /** An evaluation of the context, as a page of that context gets them. */
      const evaluate = async (pageId: number, score: string, contextId = AMS, createdAt?: Date) => {
        const { id } = await createEvaluation(h.dataSource, {
          pageId,
          score,
          ...(createdAt && { createdAt }),
        });
        await createEvaluationContext(h.dataSource, { evaluationId: id, contextId });
      };
      /** An AMS page; with a score, it also gets an AMS evaluation. */
      const newPage = async (websiteId: number, score?: string) => {
        const { id } = await createPage(h.dataSource, { websiteId });
        await createPageContext(h.dataSource, { pageId: id, contextId: AMS });
        if (score) await evaluate(id, score);
        return id;
      };
      /** A directory of the websites that have its tags, as its strategy decides. */
      const newDirectoryWith = async (strategy: TagMatchingStrategyType, tagIds: number[]) => {
        const id = await newDirectory({ tagMatchingStrategy: strategy });
        await createDirectoryTags(h.dataSource, id, tagIds);
        return id;
      };
      const newTag = async () => (await createTag(h.dataSource)).id;
      const tag = async (websiteId: number, ...tagIds: number[]) => {
        for (const tagId of tagIds) await createTagWebsite(h.dataSource, { tagId, websiteId });
      };
      const scoreOf = async (id: number) => (await list({ filters: { id } })).data[0].avgScore;

      it('is the average of the scores of its websites, not of its pages', async () => {
        const t = await newTag();
        const [a, b] = [await newWebsite(), await newWebsite()];
        await newPage(a, '8.0');
        await newPage(b, '4.0');
        await newPage(b, '6.0'); // website b: 5.0, so the directory: (8.0 + 5.0) / 2
        await tag(a, t);
        await tag(b, t);

        expect(await scoreOf(await newDirectoryWith('UNION', [t]))).toBe(6.5);
      });

      it('ignores websites without score, and is null when none has one', async () => {
        const t = await newTag();
        const [scored, unscored] = [await newWebsite(), await newWebsite()];
        await newPage(scored, '7.0');
        await newPage(unscored);
        await tag(scored, t);
        await tag(unscored, t);
        const t2 = await newTag();
        await tag(await newWebsite(), t2);

        expect(await scoreOf(await newDirectoryWith('UNION', [t]))).toBe(7);
        expect(await scoreOf(await newDirectoryWith('UNION', [t2]))).toBeNull();
        expect(await scoreOf(await newDirectory())).toBeNull(); // no tags
      });

      it('follows the tag strategy of the directory', async () => {
        const [t1, t2] = [await newTag(), await newTag()];
        const [both, one] = [await newWebsite(), await newWebsite()];
        await newPage(both, '8.0');
        await newPage(one, '2.0');
        await tag(both, t1, t2);
        await tag(one, t1);

        expect(await scoreOf(await newDirectoryWith('UNION', [t1, t2]))).toBe(5);
        expect(await scoreOf(await newDirectoryWith('INTERSECTION', [t1, t2]))).toBe(8);
      });

      it('counts only the AMS pages, and their AMS evaluations', async () => {
        const t = await newTag();
        const [mixed, onlyMonitor] = [await newWebsite(), await newWebsite()];
        const page = await newPage(mixed, '6.0');
        await evaluate(page, '1.0', MONITOR, new Date(Date.now() + 60_000)); // the latest of all
        const notAms = (await createPage(h.dataSource, { websiteId: mixed })).id;
        await evaluate(notAms, '10.0'); // an AMS evaluation, on a page that is not an AMS page
        const monitorPage = (await createPage(h.dataSource, { websiteId: onlyMonitor })).id;
        await createPageContext(h.dataSource, { pageId: monitorPage, contextId: MONITOR });
        await evaluate(monitorPage, '9.0', MONITOR);
        await tag(mixed, t);
        await tag(onlyMonitor, t);

        expect(await scoreOf(await newDirectoryWith('UNION', [t]))).toBe(6);
      });

      it('leaves out removed websites', async () => {
        const t = await newTag();
        const [kept, removed] = [await newWebsite(), await newWebsite()];
        await newPage(kept, '6.0');
        await newPage(removed, '2.0');
        await tag(kept, t);
        await tag(removed, t);
        await h.dataSource.query('UPDATE websites SET deleted_at = now() WHERE id = $1', [removed]);

        expect(await scoreOf(await newDirectoryWith('UNION', [t]))).toBe(6);
      });

      it('sorts by score, leaving directories without score last', async () => {
        const make = async (score?: string) => {
          const t = await newTag();
          const website = await newWebsite();
          await newPage(website, score);
          await tag(website, t);
          return newDirectoryWith('UNION', [t]);
        };
        const [none, low, high] = [await make(), await make('2.0'), await make('9.0')];

        expect(await ids({ sorts: { score: 'DESC' } })).toEqual([high, low, none]);
        expect(await ids({ sorts: { score: 'ASC' } })).toEqual([low, high, none]);
        const page = await list({ sorts: { score: 'DESC' }, pagination: { limit: 2, page: 2 } });
        expect(page.data.map((d) => d.id)).toEqual([none]);
        expect(page.meta.totalItems).toBe(3);
      });
    });

    it('paginates', async () => {
      for (let i = 0; i < 3; i++) await newDirectory();

      const body = await list({ pagination: { limit: 2, page: 2 } });

      expect(body.data).toHaveLength(1);
      expect(body.meta).toMatchObject({ totalItems: 3, totalPages: 2, currentPage: 2 });
    });
  });

  describe('getDirectory', () => {
    it('returns the directory', async () => {
      const id = await newDirectory({ name: 'Public' });

      expect(await h.service.getDirectory(id)).toMatchObject({ id, name: 'Public' });
    });

    it('throws NotFound when it does not exist', async () => {
      await expect(h.service.getDirectory(999999)).rejects.toThrow(NotFoundException);
    });
  });

  it('createOne stores the strategy as tagMatchingStrategy, and who created it', async () => {
    const dto = { name: 'Public', strategy: 'INTERSECTION' as const, isInObservatory: true };

    const { id } = await h.service.createOne(dto, { user: author });

    expect(await find(id)).toMatchObject({
      name: 'Public',
      tagMatchingStrategy: 'INTERSECTION',
      isInObservatory: true,
      createdById: author.id,
      updatedById: null,
    });
  });

  describe('update', () => {
    it('changes only the given fields of that directory, and stores who did it', async () => {
      const id = await newDirectory({ name: 'Old', isInObservatory: true });
      const other = await newDirectory({ name: 'Other' });

      const updated = await update(id, { name: 'New' });

      const expected = { name: 'New', isInObservatory: true };
      expect(updated).toMatchObject(expected);
      expect(await find(id)).toMatchObject({ ...expected, updatedById: editor.id });
      expect(await find(other)).toMatchObject({ name: 'Other', updatedById: null });
    });

    it('changes the matching strategy', async () => {
      const id = await newDirectory();

      await update(id, { strategy: 'INTERSECTION' });

      expect(await find(id)).toMatchObject({ tagMatchingStrategy: 'INTERSECTION' });
    });

    it('throws NotFound when it does not exist', async () => {
      await newDirectory({ name: 'Kept' });

      await expect(update(999999, { name: 'New' })).rejects.toThrow(NotFoundException);

      expect(await h.dataSource.getRepository(Directory).countBy({ name: 'Kept' })).toBe(1);
    });
  });

  describe('delete', () => {
    it('removes only that directory, keeping its tags', async () => {
      const id = await newDirectory();
      const kept = await newDirectory();
      const tag = await createTag(h.dataSource);
      await createDirectoryTags(h.dataSource, id, [tag.id]);

      await remove(id);

      expect(await find(id)).toBeNull();
      expect(await find(kept)).not.toBeNull();
      expect(await h.dataSource.getRepository(Tag).count()).toBe(1);
    });

    it('throws NotFound when it does not exist', async () => {
      await expect(remove(999999)).rejects.toThrow(NotFoundException);
    });

    it('leaves the other directories when it does not exist', async () => {
      await newDirectory();

      await remove(999999).catch(() => undefined);

      expect(await count()).toBe(1);
    });
  });
});
