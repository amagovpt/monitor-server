import { NotFoundException } from '@nestjs/common';

import { AuthenticatedUser } from 'src/core/authentication/interfaces/types';
import { createDirectory, createDirectoryTags, createTag } from 'test/factories';
import { setupDirectoryHarness } from 'test/harnesses/directory.test-harness';
import { Tag } from '../tag/tag.entity';
import { Directory } from './directory.entity';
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
        'createdAt',
        'id',
        'isInObservatory',
        'name',
        'tagMatchingStrategy',
        'updatedAt',
      ]);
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
